// Remote Process Takeover panel & modal (#221):
// Discover and take over (or co-view/watch) live terminal processes running on another computer
// via Qutty's persistent `ptyd` over OpenSSH `-W` Unix-socket tunneling, with instant fallback
// discovery & attach for `tmux` and `screen` sessions on hosts without Qutty installed.

import { useCallback, useEffect, useState } from "denext";
import type { RemoteTakeoverClient } from "../lib/pty-client.ts";
import type { PtydAttachMode } from "../lib/ptyd/protocol.ts";
import {
  parseRemoteHostInput,
  type RemoteHostProbeResult,
  type RemoteHostSession,
  type RemoteTakeoverHostEntry,
} from "../lib/ptyd/remote-takeover.ts";
import { type SshTarget, targetLabel } from "../lib/ssh-config.ts";
import { Modal } from "./modal.tsx";

export type RemoteTakeoverHostItem = RemoteTakeoverHostEntry;

export interface RemoteTakeoverPanelProps {
  readonly client?: RemoteTakeoverClient;
  /** Pre-known hosts (from `~/.ssh/config`, Qutty Remote peers, and Tailscale discovery). */
  readonly hosts: readonly RemoteTakeoverHostItem[];
  /** Optional initial host to probe right away. */
  readonly initialHost?: SshTarget;
  /** True while local CLI / Tailscale peer auto-discovery is in progress. */
  readonly discovering?: boolean;
  /** Re-run Tailscale / local CLI host discovery. */
  onRefreshHosts?(): void;
  /** Attach/Take Over or Watch a discovered remote session in a native Qutty tile. */
  onAttach(
    target: SshTarget,
    session: RemoteHostSession,
    mode: PtydAttachMode,
  ): Promise<void> | void;
  /** Spawn a brand-new persistent shell inside the remote machine's `ptyd`. */
  onSpawnPersistent(
    target: SshTarget,
    socketPath: string,
    defaultShell?: string,
  ): Promise<void> | void;
  /** Open a standard interactive SSH tile to `target` (e.g. to start Qutty or run setup). */
  onOpenSsh?(target: SshTarget): void;
}

/** Interactive remote host session browser & process takeover workbench. */
export function RemoteTakeoverPanel(props: RemoteTakeoverPanelProps) {
  const [customHost, setCustomHost] = useState("");
  const [selected, setSelected] = useState<SshTarget | null>(
    props.initialHost ?? props.hosts[0]?.target ?? null,
  );
  const [probe, setProbe] = useState<RemoteHostProbeResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [actingId, setActingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runProbe = useCallback(async (target: SshTarget) => {
    setSelected(target);
    setError(null);
    if (!props.client) {
      setProbe(null);
      setError("Remote process takeover requires the Qutty desktop app.");
      return;
    }
    setLoading(true);
    try {
      const res = await props.client.probe(target);
      setProbe(res);
      if (!res.ok && res.error) setError(res.error);
    } catch (err) {
      setProbe(null);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [props.client]);

  useEffect(() => {
    if (selected && props.client) {
      void runProbe(selected);
    }
  }, []);

  const submitCustomHost = (e: { preventDefault(): void }) => {
    e.preventDefault();
    const parsed = parseRemoteHostInput(customHost);
    if (!parsed) {
      setError("Enter a valid SSH host or user@host[:port].");
      return;
    }
    void runProbe(parsed);
  };

  const handleAttach = async (
    session: RemoteHostSession,
    mode: PtydAttachMode,
  ) => {
    if (!selected) return;
    setActingId(`${session.kind}:${session.id}:${mode}`);
    setError(null);
    try {
      await props.onAttach(selected, session, mode);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setActingId(null);
    }
  };

  const handleSpawn = async () => {
    if (!selected || !probe?.ptydSocket) return;
    setActingId("spawn");
    setError(null);
    try {
      await props.onSpawnPersistent(
        selected,
        probe.ptydSocket,
        probe.defaultShell,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setActingId(null);
    }
  };

  const handleKill = async (session: RemoteHostSession) => {
    if (!selected || !props.client || !session.socketPath) return;
    setActingId(`kill:${session.id}`);
    setError(null);
    try {
      await props.client.kill({
        target: selected,
        socketPath: session.socketPath,
        sessionId: session.id,
      });
      await runProbe(selected);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setActingId(null);
    }
  };

  const selectedLabel = selected ? targetLabel(selected) : null;

  return (
    <div class="rtk-layout" data-testid="remote-takeover-panel">
      <aside class="rtk-hosts">
        <div class="rtk-section-row">
          <div class="rtk-section-head">Machines</div>
          {props.onRefreshHosts && (
            <button
              type="button"
              class="rtk-mini-btn"
              data-testid="rtk-refresh-hosts"
              disabled={props.discovering}
              title="Auto-discover Tailscale and local CLI peers"
              onClick={props.onRefreshHosts}
            >
              {props.discovering ? "Scanning…" : "Scan Tailscale"}
            </button>
          )}
        </div>
        <form class="rtk-host-form" onSubmit={submitCustomHost}>
          <input
            type="text"
            class="rtk-input"
            data-testid="rtk-host-input"
            placeholder="user@host or SSH alias…"
            value={customHost}
            onInput={(e) => setCustomHost((e.target as HTMLInputElement).value)}
          />
          <button
            type="submit"
            class="rtk-btn"
            data-testid="rtk-host-probe"
            disabled={loading || !customHost.trim()}
          >
            Probe
          </button>
        </form>
        <div class="rtk-host-list">
          {props.hosts.length === 0 && (
            <div class="rtk-empty-small">
              {props.discovering ? "Scanning Tailscale & local hosts…" : (
                <>
                  No saved SSH or Tailscale hosts yet — enter{" "}
                  <code>user@host</code> above.
                </>
              )}
            </div>
          )}
          {props.hosts.map((h) => {
            const active = selectedLabel === targetLabel(h.target);
            return (
              <button
                key={h.label + targetLabel(h.target)}
                type="button"
                class={`rtk-host-item${active ? " is-active" : ""}`}
                onClick={() => void runProbe(h.target)}
              >
                <span class="rtk-host-top">
                  {h.online !== undefined && (
                    <span
                      class={`rtk-dot${
                        h.online ? " is-online" : " is-offline"
                      }`}
                      title={h.online ? "Online" : "Offline"}
                    />
                  )}
                  <span class="rtk-host-name">{h.label}</span>
                  {h.provider && (
                    <span class="rtk-provider-pill">{h.provider}</span>
                  )}
                </span>
                {h.subtitle && <span class="rtk-host-sub">{h.subtitle}</span>}
              </button>
            );
          })}
        </div>
      </aside>

      <section class="rtk-main">
        {!selected && (
          <div class="rtk-empty">
            Choose a machine on the left or enter <code>user@host</code>{" "}
            to inspect live Qutty <code>ptyd</code>, <code>tmux</code>, and{" "}
            <code>screen</code> processes ready to take over or watch.
          </div>
        )}

        {selected && (
          <>
            <div class="rtk-header">
              <div class="rtk-header-meta">
                <strong>{probe?.hostname || selectedLabel}</strong>
                {probe?.os && <span class="rtk-badge">{probe.os}</span>}
                {probe?.ptydRunning
                  ? (
                    <span class="rtk-badge is-ok">
                      Qutty ptyd live
                    </span>
                  )
                  : probe?.ok
                  ? <span class="rtk-badge">No ptyd socket</span>
                  : null}
                {probe?.hasTmux && <span class="rtk-badge">tmux</span>}
                {probe?.hasScreen && <span class="rtk-badge">screen</span>}
              </div>
              <div class="rtk-header-actions">
                {probe?.ptydRunning && probe.ptydSocket && (
                  <button
                    type="button"
                    class="rtk-btn is-primary"
                    data-testid="rtk-spawn-btn"
                    disabled={actingId !== null}
                    onClick={() => void handleSpawn()}
                  >
                    + New Persistent Shell
                  </button>
                )}
                {props.onOpenSsh && (
                  <button
                    type="button"
                    class="rtk-btn"
                    onClick={() => props.onOpenSsh?.(selected)}
                  >
                    SSH Shell
                  </button>
                )}
                <button
                  type="button"
                  class="rtk-btn"
                  disabled={loading}
                  onClick={() => void runProbe(selected)}
                >
                  {loading ? "Probing…" : "Refresh"}
                </button>
              </div>
            </div>

            {error && <div class="rtk-error">{error}</div>}

            {loading && !probe && (
              <div class="rtk-empty">
                Inspecting live sessions on <code>{selectedLabel}</code>…
              </div>
            )}

            {probe && probe.ok && probe.sessions.length === 0 && (
              <div class="rtk-empty">
                <p>
                  No live terminal processes found on{" "}
                  <code>{probe.hostname ?? selectedLabel}</code>.
                </p>
                {probe.ptydRunning
                  ? (
                    <p class="rtk-hint">
                      Click <strong>+ New Persistent Shell</strong>{" "}
                      above to start a remote shell managed by <code>ptyd</code>
                      {" "}
                      that stays running even if you close Qutty or switch
                      networks.
                    </p>
                  )
                  : (
                    <p class="rtk-hint">
                      {probe.hasQutty
                        ? "Open Qutty on this machine (with Keep shells running enabled) to expose zero-onion live ptyd sessions over SSH."
                        : "Install Qutty on this machine for native ptyd takeover, or start a tmux/screen session to attach over SSH."}
                    </p>
                  )}
              </div>
            )}

            {probe && probe.sessions.length > 0 && (
              <div class="rtk-session-list" data-testid="rtk-session-list">
                {probe.sessions.map((s) => {
                  const busy = actingId !== null;
                  const viewersLabel = s.exited
                    ? "Exited (replay)"
                    : s.viewers === 0
                    ? "Detached"
                    : s.viewers === 1
                    ? "1 viewer"
                    : `${s.viewers} viewers`;
                  return (
                    <div
                      key={`${s.kind}:${s.id}`}
                      class="rtk-session-row"
                      data-testid="rtk-session-row"
                    >
                      <div class="rtk-session-info">
                        <div class="rtk-session-title">
                          <span class={`rtk-kind is-${s.kind}`}>
                            {s.kind.toUpperCase()}
                          </span>
                          <span class="rtk-session-cmd">
                            {s.command || s.id}
                          </span>
                          <span
                            class={`rtk-viewer-pill${
                              s.attached ? " is-live" : ""
                            }`}
                          >
                            {viewersLabel}
                          </span>
                        </div>
                        <div class="rtk-session-meta">
                          <span>id: {s.id}</span>
                          {s.pid !== undefined && <span>pid {s.pid}</span>}
                          {s.cols !== undefined && s.rows !== undefined && (
                            <span>
                              {s.cols}×{s.rows}
                            </span>
                          )}
                          {s.windows !== undefined && (
                            <span>
                              {s.windows}{" "}
                              {s.windows === 1 ? "window" : "windows"}
                            </span>
                          )}
                          {s.cwd && (
                            <span class="rtk-cwd" title={s.cwd}>{s.cwd}</span>
                          )}
                        </div>
                      </div>
                      <div class="rtk-session-actions">
                        <button
                          type="button"
                          class="rtk-btn is-primary"
                          data-testid={`rtk-takeover-${s.id}`}
                          disabled={busy}
                          title="Take over this live process in a Qutty tile (full replay + resize; closing the tile detaches without killing it)"
                          onClick={() => void handleAttach(s, "takeover")}
                        >
                          Take Over
                        </button>
                        {!s.exited && (
                          <button
                            type="button"
                            class="rtk-btn"
                            data-testid={`rtk-watch-${s.id}`}
                            disabled={busy}
                            title="Mirror this live session without stealing host resize or kicking off other viewers"
                            onClick={() => void handleAttach(s, "watch")}
                          >
                            Watch
                          </button>
                        )}
                        {s.kind === "ptyd" && s.socketPath && !s.exited && (
                          <button
                            type="button"
                            class="rtk-btn is-danger"
                            disabled={busy}
                            title="Terminate this remote process (SIGTERM)"
                            onClick={() =>
                              void handleKill(s)}
                          >
                            End
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

/** Standalone modal wrapper for Command Palette (`Cmd+K`) and SSH Connections launch. */
export function RemoteTakeoverModal(
  props: RemoteTakeoverPanelProps & { onClose(): void },
) {
  return (
    <Modal
      label="Remote Process Takeover"
      class="rtk-modal"
      testid="remote-takeover-modal"
      onClose={props.onClose}
    >
      <div class="rtk-modal-head">
        <h3>Remote Process Takeover</h3>
        <button
          type="button"
          class="btn-quiet agent-btn"
          onClick={props.onClose}
        >
          Close
        </button>
      </div>
      <p class="rtk-lead">
        Attach to, take over, or co-view live terminal processes running on your
        other computers over SSH — closing the tile detaches cleanly without
        stopping the remote process.
      </p>
      <RemoteTakeoverPanel
        client={props.client}
        hosts={props.hosts}
        initialHost={props.initialHost}
        discovering={props.discovering}
        onRefreshHosts={props.onRefreshHosts}
        onAttach={async (target, session, mode) => {
          await props.onAttach(target, session, mode);
          props.onClose();
        }}
        onSpawnPersistent={async (target, socketPath, shell) => {
          await props.onSpawnPersistent(target, socketPath, shell);
          props.onClose();
        }}
        onOpenSsh={props.onOpenSsh
          ? (t) => {
            props.onOpenSsh?.(t);
            props.onClose();
          }
          : undefined}
      />
    </Modal>
  );
}
