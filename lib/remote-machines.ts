// Remote machines: cross-machine discovery of remote tmux sessions & coding agents over SSH (#42).
//
// Probing runs strictly read-only over `BatchMode=yes` SSH (reusing an open ControlMaster when
// available so it returns in milliseconds and never blocks on a password prompt).

import type { SshHost, SshTarget } from "./ssh-config.ts";
import { targetLabel } from "./ssh-config.ts";

export type RemoteAgentHarness = "claude" | "codex" | "opencode" | "hermes";

export interface RemoteSession {
  name: string;
  windows: number;
  attached: boolean;
}

export interface RemoteAgent {
  pid: number;
  harness: RemoteAgentHarness;
  command: string;
}

export interface RemoteMachineProbe {
  target: string;
  reachable: boolean;
  sessions: RemoteSession[];
  agents: RemoteAgent[];
  checkedAt: number;
  error?: string;
}

export interface RemoteMachineRow {
  host: SshHost;
  target: SshTarget;
  label: string;
  /** Live SSH tile IDs in this workspace currently connected to this host. */
  activeTileIds: string[];
  probe?: RemoteMachineProbe;
}

/** Single read-only POSIX shell command that inspects tmux sessions and running coding agents. */
export const REMOTE_PROBE_SCRIPT = "printf '===TMUX===\\n'; " +
  "tmux list-sessions -F '#{session_name}\t#{session_windows}\t#{session_attached}' 2>/dev/null || true; " +
  "printf '===AGENTS===\\n'; " +
  "ps -eo pid=,args= 2>/dev/null | grep -E '(^|[ /])(claude|codex|opencode|hermes)([[:space:]]|$)' | grep -v grep | head -n 20 || true";

const SAFE_SESSION_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const HARNESS_RE = /(?:^|[ /])(claude|codex|opencode|hermes)(?:\s|$)/;

/** Validate a remote tmux session name and build the attach command, or `undefined` if unsafe. */
export function tmuxAttachCommand(sessionName: string): string | undefined {
  if (!SAFE_SESSION_NAME.test(sessionName)) return undefined;
  return `tmux attach -t ${sessionName}`;
}

/** Parse stdout of {@linkcode REMOTE_PROBE_SCRIPT} into structured sessions & remote agents. */
export function parseRemoteProbeOutput(
  target: string,
  stdout: string,
  checkedAt = Date.now(),
): RemoteMachineProbe {
  const sessions: RemoteSession[] = [];
  const agents: RemoteAgent[] = [];
  let section: "none" | "tmux" | "agents" = "none";

  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line === "===TMUX===") {
      section = "tmux";
      continue;
    }
    if (line === "===AGENTS===") {
      section = "agents";
      continue;
    }
    if (section === "tmux") {
      const parts = line.split("\t");
      const name = parts[0]?.trim() ?? "";
      if (!SAFE_SESSION_NAME.test(name)) continue;
      const windows = Math.max(1, Number.parseInt(parts[1] ?? "1", 10) || 1);
      const attached = (Number.parseInt(parts[2] ?? "0", 10) || 0) > 0;
      sessions.push({ name, windows, attached });
    } else if (section === "agents") {
      const m = /^(\d+)\s+(.+)$/.exec(line);
      if (!m) continue;
      const pid = Number.parseInt(m[1], 10);
      const command = m[2].trim();
      const hm = HARNESS_RE.exec(command);
      if (!hm) continue;
      agents.push({
        pid,
        harness: hm[1] as RemoteAgentHarness,
        command: command.slice(0, 120),
      });
    }
  }

  return {
    target,
    reachable: true,
    sessions: sessions.slice(0, 24),
    agents: agents.slice(0, 20),
    checkedAt,
  };
}

/**
 * Combine configured SSH hosts, live SSH tiles in the workspace, and latest remote probe results
 * into a unified cross-machine list sorted by active/connected first.
 */
export function summarizeRemoteMachines(
  hosts: readonly SshHost[],
  liveTiles: readonly { id: string; target: SshTarget }[],
  probes: Readonly<Record<string, RemoteMachineProbe>>,
): RemoteMachineRow[] {
  const tilesByLabel = new Map<string, string[]>();
  for (const t of liveTiles) {
    const label = targetLabel(t.target);
    const list = tilesByLabel.get(label) ?? [];
    list.push(t.id);
    tilesByLabel.set(label, list);
  }

  const rows: RemoteMachineRow[] = hosts.map((host) => {
    const target: SshTarget = { alias: host.alias };
    const label = targetLabel(target);
    return {
      host,
      target,
      label,
      activeTileIds: tilesByLabel.get(label) ?? [],
      probe: probes[label],
    };
  });

  rows.sort((a, b) => {
    const aLive = a.activeTileIds.length > 0 ? 1 : 0;
    const bLive = b.activeTileIds.length > 0 ? 1 : 0;
    if (aLive !== bLive) return bLive - aLive;
    const aReach = a.probe?.reachable ? 1 : 0;
    const bReach = b.probe?.reachable ? 1 : 0;
    if (aReach !== bReach) return bReach - aReach;
    return a.host.alias.localeCompare(b.host.alias);
  });

  return rows;
}
