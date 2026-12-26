// Unified Remote SSH Workspace Host Tree / Picker (Issue #267):
// Shows Local + configured SSH & Tailscale hosts with live connection phase indicator,
// detected remote tools (`rg`, `git`, `python3`, `node`, `deno`, LSP servers), live remote agent
// status rollup, and 1-click "Open Remote Editor", "Open Remote Git", "Open SSH Terminal", and
// "Connect / Reconnect" actions.

import { useCallback, useEffect, useMemo, useState } from "denext";
import { Modal } from "./modal.tsx";
import type { SshHost, SshTarget } from "../lib/ssh-config.ts";
import type { DiscoveredHost } from "../lib/ssh/termius.ts";
import type { RemoteMachineProbe } from "../lib/remote-machines.ts";
import {
  buildUnifiedHostTree,
  formatRemoteSshUri,
  isValidRemoteAbsPath,
  isValidRemoteHostAlias,
  type RemoteHostPhase,
  remoteTargetFromHost,
  type UnifiedHostEntry,
} from "../lib/ssh/workspace-host.ts";

export interface RemoteHostsPanelProps {
  readonly localHome?: string;
  readonly localFolders?: readonly string[];
  readonly localAgents?: {
    readonly total: number;
    readonly busy: number;
    readonly harnesses: readonly string[];
  };
  readonly sshHosts: readonly SshHost[];
  readonly discoveredHosts?: readonly DiscoveredHost[];
  readonly phases: Readonly<Record<string, RemoteHostPhase>>;
  readonly openRemoteFolders?: readonly string[];
  readonly probes?: Readonly<Record<string, RemoteMachineProbe>>;
  readonly discovering?: boolean;
  onRefresh?(): void;
  onConnectHost(host: string): Promise<RemoteHostPhase>;
  onDisconnectHost(host: string): Promise<RemoteHostPhase>;
  onOpenEditor(rootPath: string): void;
  onOpenGit(rootPath: string): void;
  onOpenSshTerminal(target: SshTarget): void;
  onClose?(): void;
}

function phaseLabel(phase: RemoteHostPhase): string {
  switch (phase.kind) {
    case "connected":
      return "Connected";
    case "connecting":
      return `Connecting (${phase.attempt})…`;
    case "reconnecting":
      return `Reconnecting (${phase.attempt})…`;
    case "error":
      return "Error";
    case "disconnected":
      return "Disconnected";
  }
}

function phaseTone(phase: RemoteHostPhase): string {
  switch (phase.kind) {
    case "connected":
      return "is-connected";
    case "connecting":
    case "reconnecting":
      return "is-pending";
    case "error":
      return "is-error";
    case "disconnected":
      return "is-disconnected";
  }
}

/** Unified Host Tree & Remote SSH Workspace launcher panel. */
function RemoteHostsPanel(props: RemoteHostsPanelProps) {
  const entries = useMemo(
    () =>
      buildUnifiedHostTree({
        localHome: props.localHome,
        localFolders: props.localFolders,
        localAgents: props.localAgents,
        sshHosts: props.sshHosts,
        discoveredHosts: props.discoveredHosts,
        phases: props.phases,
        openRemoteFolders: props.openRemoteFolders,
        probes: props.probes,
      }),
    [
      props.localHome,
      props.localFolders,
      props.localAgents,
      props.sshHosts,
      props.discoveredHosts,
      props.phases,
      props.openRemoteFolders,
      props.probes,
    ],
  );

  const [selectedId, setSelectedId] = useState<string>(
    () => entries[1]?.id ?? entries[0]?.id ?? "local",
  );
  const [customHost, setCustomHost] = useState("");
  const [folderByHost, setFolderByHost] = useState<Record<string, string>>({});
  const [busyHost, setBusyHost] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selected: UnifiedHostEntry | undefined = useMemo(
    () => entries.find((e) => e.id === selectedId) ?? entries[0],
    [entries, selectedId],
  );

  // Seed default remote folder from probed `$HOME` when connected.
  useEffect(() => {
    if (!selected?.hostAlias) return;
    if (selected.phase.kind !== "connected") return;
    const alias = selected.hostAlias;
    const remoteHome = selected.phase.remoteHome;
    setFolderByHost((prev) =>
      prev[alias] ? prev : { ...prev, [alias]: remoteHome }
    );
  }, [selected?.hostAlias, selected?.phase]);

  const activeHostAlias = selected?.hostAlias;
  const activeFolder = activeHostAlias
    ? (folderByHost[activeHostAlias] ??
      (selected?.phase.kind === "connected" ? selected.phase.remoteHome : "/"))
    : (props.localHome ?? "/");

  const handleConnect = useCallback(async (host: string) => {
    setError(null);
    setBusyHost(host);
    try {
      const next = await props.onConnectHost(host);
      if (next.kind === "connected") {
        setFolderByHost((prev) => ({
          ...prev,
          [host]: prev[host] || next.remoteHome,
        }));
      } else if (next.kind === "error") {
        setError(next.message);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyHost(null);
    }
  }, [props.onConnectHost]);

  const handleDisconnect = useCallback(async (host: string) => {
    setError(null);
    setBusyHost(host);
    try {
      await props.onDisconnectHost(host);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyHost(null);
    }
  }, [props.onDisconnectHost]);

  const handleCustomSubmit = (e: { preventDefault(): void }) => {
    e.preventDefault();
    const trimmed = customHost.trim();
    if (!isValidRemoteHostAlias(trimmed)) {
      setError("Enter a valid SSH host alias or user@host[:port].");
      return;
    }
    setError(null);
    void handleConnect(trimmed);
  };

  const resolveSelectedUri = (): string | null => {
    if (!selected) return null;
    if (selected.kind === "local") return activeFolder || "/";
    if (!activeHostAlias) return null;
    const path = activeFolder.trim() || "/";
    if (!isValidRemoteAbsPath(path)) {
      setError(
        "Remote folder must be an absolute POSIX path (e.g. /home/user/repo).",
      );
      return null;
    }
    return formatRemoteSshUri(activeHostAlias, path);
  };

  const openRemoteEditor = () => {
    const uri = resolveSelectedUri();
    if (!uri) return;
    props.onOpenEditor(uri);
    props.onClose?.();
  };

  const openRemoteGit = () => {
    const uri = resolveSelectedUri();
    if (!uri) return;
    props.onOpenGit(uri);
    props.onClose?.();
  };

  const openTerminal = () => {
    if (!activeHostAlias) return;
    try {
      props.onOpenSshTerminal(remoteTargetFromHost(activeHostAlias));
      props.onClose?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div class="rhw-layout" data-testid="remote-hosts-panel">
      <aside class="rhw-sidebar" aria-label="Workspace hosts">
        <div class="rhw-section-head">
          <span>Hosts ({entries.length})</span>
          {props.onRefresh && (
            <button
              type="button"
              class="rhw-btn"
              disabled={props.discovering}
              onClick={props.onRefresh}
            >
              {props.discovering ? "Scanning…" : "Refresh"}
            </button>
          )}
        </div>

        <form class="rhw-quick-form" onSubmit={handleCustomSubmit}>
          <input
            type="text"
            class="rhw-input"
            placeholder="Quick host (user@host)…"
            aria-label="Quick connect SSH host"
            value={customHost}
            onInput={(e) =>
              setCustomHost((e.currentTarget as HTMLInputElement).value)}
          />
          <button
            type="submit"
            class="rhw-btn is-primary"
            disabled={!customHost.trim() || busyHost !== null}
          >
            Connect
          </button>
        </form>

        <ul class="rhw-host-list" role="listbox" aria-label="Unified Host Tree">
          {entries.map((entry) => {
            const active = selected?.id === entry.id;
            return (
              <li key={entry.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  class={`rhw-host-row${active ? " is-active" : ""}`}
                  data-testid={`rhw-host-${entry.id}`}
                  onClick={() => {
                    setSelectedId(entry.id);
                    setError(null);
                  }}
                >
                  <div class="rhw-host-top">
                    <span
                      class={`rhw-dot ${phaseTone(entry.phase)}`}
                      title={phaseLabel(entry.phase)}
                    />
                    <span class="rhw-host-label">{entry.label}</span>
                    <span class="rhw-host-kind">{entry.kind}</span>
                  </div>
                  {entry.detail && (
                    <div class="rhw-host-detail">{entry.detail}</div>
                  )}
                  <div class="rhw-host-meta">
                    <span>{phaseLabel(entry.phase)}</span>
                    {entry.agentRollup.total > 0 && (
                      <span class="rhw-agent-pill">
                        {entry.agentRollup.total} agent
                        {entry.agentRollup.total === 1 ? "" : "s"}
                      </span>
                    )}
                    {entry.openFolders.length > 0 && (
                      <span class="rhw-folder-pill">
                        {entry.openFolders.length} open
                      </span>
                    )}
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      <section class="rhw-detail" aria-label="Selected host details">
        {selected && (
          <>
            <header class="rhw-detail-head">
              <div>
                <h4 class="rhw-detail-title">{selected.label}</h4>
                <p class="rhw-detail-sub">
                  {selected.detail ?? selected.kind}
                </p>
              </div>
              <div class="rhw-detail-actions">
                <span class={`rhw-phase-badge ${phaseTone(selected.phase)}`}>
                  {phaseLabel(selected.phase)}
                </span>
                {activeHostAlias && (
                  selected.phase.kind === "connected"
                    ? (
                      <button
                        type="button"
                        class="rhw-btn"
                        disabled={busyHost === activeHostAlias}
                        onClick={() => void handleDisconnect(activeHostAlias)}
                      >
                        Disconnect
                      </button>
                    )
                    : (
                      <button
                        type="button"
                        class="rhw-btn is-primary"
                        disabled={busyHost === activeHostAlias}
                        onClick={() => void handleConnect(activeHostAlias)}
                      >
                        {selected.phase.kind === "reconnecting" ||
                            selected.phase.kind === "error"
                          ? "Reconnect"
                          : "Connect"}
                      </button>
                    )
                )}
              </div>
            </header>

            {error && (
              <div class="rhw-error" role="alert" data-testid="rhw-error">
                {error}
              </div>
            )}

            {selected.phase.kind === "reconnecting" && (
              <div class="rhw-banner">
                Connection interrupted ({selected.phase.lastError}). Local
                editor buffers remain preserved — click Reconnect to resume.
              </div>
            )}

            {selected.phase.kind === "connected" && activeHostAlias && (
              <div class="rhw-caps" data-testid="rhw-capabilities">
                <div class="rhw-caps-label">Detected Remote Tools</div>
                <div class="rhw-caps-chips">
                  {(["rg", "git", "python3", "node", "deno"] as const).map(
                    (tool) => (
                      <span
                        key={tool}
                        class={`rhw-cap-chip${
                          selected.phase.kind === "connected" &&
                            selected.phase.capabilities[tool]
                            ? " is-present"
                            : ""
                        }`}
                      >
                        {tool}
                      </span>
                    ),
                  )}
                </div>
                {selected.phase.capabilities.lspServers.length > 0 && (
                  <div class="rhw-caps-lsp">
                    <span class="rhw-caps-label">LSP Servers:</span>{" "}
                    {selected.phase.capabilities.lspServers.join(", ")}
                  </div>
                )}
              </div>
            )}

            {selected.agentRollup.total > 0 && (
              <div class="rhw-agents">
                <span class="rhw-caps-label">Live Agents:</span>{" "}
                {selected.agentRollup.total} active (
                {selected.agentRollup.harnesses.join(", ")})
              </div>
            )}

            <div class="rhw-folder-box">
              <label class="rhw-caps-label" for="rhw-folder-input">
                {selected.kind === "local"
                  ? "Local Workspace Folder"
                  : "Remote Workspace Path"}
              </label>
              <input
                id="rhw-folder-input"
                type="text"
                class="rhw-input"
                value={activeFolder}
                placeholder="/home/user/project"
                onInput={(e) => {
                  const val = (e.currentTarget as HTMLInputElement).value;
                  if (activeHostAlias) {
                    setFolderByHost((prev) => ({
                      ...prev,
                      [activeHostAlias]: val,
                    }));
                  }
                }}
              />
            </div>

            <div class="rhw-actions-bar">
              <button
                type="button"
                class="rhw-btn is-primary"
                data-testid="rhw-open-editor"
                onClick={openRemoteEditor}
              >
                Open {selected.kind === "local" ? "Local" : "Remote"} Editor
              </button>
              <button
                type="button"
                class="rhw-btn"
                data-testid="rhw-open-git"
                onClick={openRemoteGit}
              >
                Open {selected.kind === "local" ? "Local" : "Remote"} Git
              </button>
              {activeHostAlias && (
                <button
                  type="button"
                  class="rhw-btn"
                  data-testid="rhw-open-ssh"
                  onClick={openTerminal}
                >
                  Open SSH Terminal
                </button>
              )}
            </div>

            {selected.openFolders.length > 0 && (
              <div class="rhw-open-list">
                <div class="rhw-caps-label">Open Folders</div>
                {selected.openFolders.map((folder) => (
                  <div key={folder} class="rhw-open-row">
                    <span class="rhw-open-path">{folder}</span>
                    <button
                      type="button"
                      class="rhw-btn"
                      onClick={() => {
                        props.onOpenEditor(folder);
                        props.onClose?.();
                      }}
                    >
                      Editor
                    </button>
                    <button
                      type="button"
                      class="rhw-btn"
                      onClick={() => {
                        props.onOpenGit(folder);
                        props.onClose?.();
                      }}
                    >
                      Git
                    </button>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

/** Modal wrapper for the Unified Remote SSH Workspace Host Tree. */
export function RemoteHostsModal(
  props: RemoteHostsPanelProps & { onClose(): void },
) {
  return (
    <Modal
      label="Remote SSH Workspaces"
      class="rhw-modal"
      testid="remote-hosts-modal"
      onClose={props.onClose}
    >
      <div class="rhw-modal-head">
        <div>
          <h3>Remote SSH Workspaces</h3>
          <p class="rhw-lead">
            Open remote file trees, Ripgrep search, LSP, and Git over OpenSSH
            ControlMaster with zero remote daemon install.
          </p>
        </div>
        <button
          type="button"
          class="rhw-btn"
          aria-label="Close Remote SSH Workspaces"
          onClick={props.onClose}
        >
          ✕
        </button>
      </div>
      <RemoteHostsPanel {...props} />
    </Modal>
  );
}
