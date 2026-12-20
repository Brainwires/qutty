// Qutty Remote Modal (Phases 1–3):
// - Phase 1: Opt-In LAN/Tailscale Host, Ed25519 QR/URI + 6-digit SAS Pairing, Mobile PWA, Scopes & Audit Log
// - Phase 2: Self-Hostable E2EE WebRTC/rtci Signaling Relay
// - Phase 3: Personal Leader Hub, Settings/Spaces Sync & Multiplexed Desktop-to-Desktop Machine Fleet

import { useEffect, useState } from "denext";
import {
  isValidRemoteHostUrl,
  type LeaderHubRole,
  type RemoteHostConfig,
  type RemoteHostStatus,
  type RemotePermissionScope,
} from "../lib/remote/protocol.ts";
import { isValidRelayUrl } from "../lib/remote/webrtc-signaling.ts";
import {
  type PeerTransportKind,
  promotePeerToLeader,
  type RemoteMachinePeer,
  removeMachinePeer,
  summarizeFleetPeers,
  upsertMachinePeer,
} from "../lib/remote/hub-sync.ts";
import type { AgentToolsClient } from "../lib/agent/tools-client.ts";
import { Modal } from "./modal.tsx";

export function RemoteModal(props: {
  config: RemoteHostConfig;
  peers: readonly RemoteMachinePeer[];
  agentTools?: AgentToolsClient;
  onChangeConfig(next: RemoteHostConfig): void;
  onChangePeers(next: RemoteMachinePeer[]): void;
  onExportSyncBundle(): string;
  onImportSyncBundle(rawJson: string): string;
  onConnectSsh?(alias: string): void;
  onOpenRtciAccess?(): void;
  onClose(): void;
}) {
  const [tab, setTab] = useState<"host" | "relay" | "fleet">("host");
  const [draft, setDraft] = useState<RemoteHostConfig>(props.config);
  const [status, setStatus] = useState<RemoteHostStatus | null>(null);
  const [scope, setScope] = useState<RemotePermissionScope>("triage");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [peerName, setPeerName] = useState("");
  const [peerEndpoint, setPeerEndpoint] = useState("");
  const [peerTransport, setPeerTransport] = useState<PeerTransportKind>(
    "tailscale",
  );
  const [peerSsh, setPeerSsh] = useState("");
  const [importText, setImportText] = useState("");

  useEffect(() => {
    void props.agentTools?.remoteHostStatus?.().then(setStatus, () => {});
  }, [props.agentTools]);

  const startHost = async () => {
    if (!props.agentTools?.remoteHostStart) return;
    setBusy(true);
    setNotice(null);
    try {
      const nextCfg = { ...draft, enabled: true };
      props.onChangeConfig(nextCfg);
      setDraft(nextCfg);
      const st = await props.agentTools.remoteHostStart(nextCfg);
      setStatus(st);
      if (st.error) setNotice(st.error);
    } finally {
      setBusy(false);
    }
  };

  const stopHost = async () => {
    if (!props.agentTools?.remoteHostStop) return;
    setBusy(true);
    try {
      const nextCfg = { ...draft, enabled: false };
      props.onChangeConfig(nextCfg);
      setDraft(nextCfg);
      const st = await props.agentTools.remoteHostStop();
      setStatus(st);
    } finally {
      setBusy(false);
    }
  };

  const issueTicket = async () => {
    if (!props.agentTools?.remoteHostCreatePairing) return;
    setBusy(true);
    try {
      const ticket = await props.agentTools.remoteHostCreatePairing(scope);
      const st = await props.agentTools.remoteHostStatus?.();
      if (st) setStatus({ ...st, activeTicket: ticket });
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (deviceId: string) => {
    if (!props.agentTools?.remoteHostRevokeDevice) return;
    const st = await props.agentTools.remoteHostRevokeDevice(deviceId);
    setStatus(st);
  };

  const addPeer = () => {
    if (!peerName.trim() || !peerEndpoint.trim()) return;
    props.onChangePeers(upsertMachinePeer(props.peers, {
      name: peerName,
      os: "macos",
      endpoint: peerEndpoint,
      transport: peerTransport,
      online: true,
      isLeader: props.peers.length === 0,
      tiles: [],
      ...(peerSsh.trim() ? { sshAlias: peerSsh.trim() } : {}),
    }));
    setPeerName("");
    setPeerEndpoint("");
    setPeerSsh("");
  };

  const relayValid = !draft.relayUrl.trim() || isValidRelayUrl(draft.relayUrl);
  const leaderUrlValid = !draft.leaderUrl.trim() ||
    isValidRemoteHostUrl(draft.leaderUrl, draft.allowLanHttp);
  const fleetSummary = summarizeFleetPeers(props.peers);

  return (
    <Modal
      label="Qutty Remote — Mobile PWA, E2EE Relay & Leader Hub"
      testid="remote-modal"
      class="agent-env-modal"
      onClose={props.onClose}
    >
      <div class="agent-env-body">
        <div class="agent-env-head">
          <h3>Qutty Remote (Self-Hostable · E2EE)</h3>
          <div class="agent-env-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              class={`btn-quiet agent-btn${tab === "host" ? " is-active" : ""}`}
              onClick={() => setTab("host")}
            >
              Mobile PWA & Pairing
            </button>
            <button
              type="button"
              role="tab"
              class={`btn-quiet agent-btn${
                tab === "relay" ? " is-active" : ""
              }`}
              onClick={() => setTab("relay")}
            >
              E2EE Relay (rtci)
            </button>
            <button
              type="button"
              role="tab"
              class={`btn-quiet agent-btn${
                tab === "fleet" ? " is-active" : ""
              }`}
              onClick={() => setTab("fleet")}
            >
              Leader Hub & Fleet ({props.peers.length})
            </button>
          </div>
          <button
            type="button"
            class="btn-quiet agent-btn"
            onClick={props.onClose}
          >
            Close
          </button>
        </div>

        {tab === "host" && (
          <div class="agent-env-section" data-testid="remote-host-tab">
            <div class="agent-dim">
              Strictly opt-in (off by default). Zero accounts, zero Clerk, zero
              App Store — pair your phone over LAN or Tailscale using Ed25519 +
              6-digit SAS verification.
            </div>
            <div class="agent-env-form">
              <input
                type="text"
                placeholder="Machine name"
                value={draft.machineName}
                onInput={(e) =>
                  setDraft({
                    ...draft,
                    machineName: (e.currentTarget as HTMLInputElement).value,
                  })}
              />
              <input
                type="text"
                placeholder="Bind host (0.0.0.0 for LAN/Tailscale)"
                value={draft.bindHost}
                onInput={(e) =>
                  setDraft({
                    ...draft,
                    bindHost: (e.currentTarget as HTMLInputElement).value,
                  })}
              />
              <input
                type="number"
                min={1024}
                max={65535}
                value={String(draft.port)}
                onInput={(e) =>
                  setDraft({
                    ...draft,
                    port: Number((e.currentTarget as HTMLInputElement).value) ||
                      4789,
                  })}
              />
              {status?.running
                ? (
                  <button
                    type="button"
                    class="btn-quiet agent-btn is-danger"
                    disabled={busy}
                    onClick={() => void stopHost()}
                  >
                    Stop Host
                  </button>
                )
                : (
                  <button
                    type="button"
                    class="btn-primary agent-btn"
                    data-testid="remote-start-btn"
                    disabled={busy}
                    onClick={() => void startHost()}
                  >
                    Start Remote Host
                  </button>
                )}
            </div>

            {status?.running && (
              <div class="agent-env-row" data-testid="remote-running-bar">
                <span class="agent-env-badge">Listening</span>
                <code>{status.pwaUrl}</code>
                <span class="agent-changes-spacer" />
                <select
                  value={scope}
                  onChange={(e) =>
                    setScope(
                      (e.currentTarget as HTMLSelectElement)
                        .value as RemotePermissionScope,
                    )}
                >
                  <option value="view">Scope: View only</option>
                  <option value="triage">
                    Scope: Triage (approve &amp; reply)
                  </option>
                  <option value="full">Scope: Full control</option>
                </select>
                <button
                  type="button"
                  class="btn-primary agent-btn"
                  data-testid="remote-pair-ticket-btn"
                  disabled={busy}
                  onClick={() =>
                    void issueTicket()}
                >
                  New Pairing Link
                </button>
              </div>
            )}

            {status?.activeTicket && (
              <div class="agent-inbox-card" data-testid="remote-pairing-card">
                <div class="agent-inbox-card-top">
                  <strong>
                    Verify 6-digit SAS Code: {status.activeTicket.sasCode}
                  </strong>
                  <span class="agent-env-badge">
                    Scope: {status.activeTicket.defaultScope}
                  </span>
                  <span class="agent-changes-spacer" />
                  <button
                    type="button"
                    class="btn-quiet agent-btn"
                    onClick={() => {
                      void globalThis.navigator?.clipboard?.writeText(
                        status.activeTicket!.pairingUri,
                      ).then(
                        () =>
                          setNotice("Copied Mobile PWA pairing link ✓"),
                        () => {},
                      );
                    }}
                  >
                    Copy Pairing URL
                  </button>
                </div>
                <code class="agent-dim">{status.activeTicket.pairingUri}</code>
              </div>
            )}

            <div class="agent-env-form">
              <input
                type="url"
                placeholder="Optional ntfy.sh / webhook URL for away-from-desk Needs You alerts"
                value={draft.ntfyWebhookUrl}
                onInput={(e) => {
                  const next = {
                    ...draft,
                    ntfyWebhookUrl: (e.currentTarget as HTMLInputElement).value,
                  };
                  setDraft(next);
                  props.onChangeConfig(next);
                }}
              />
            </div>

            {status && status.devices.length > 0 && (
              <div class="agent-env-list">
                <strong>Paired Devices ({status.devices.length})</strong>
                {status.devices.map((d) => (
                  <div class="agent-env-row" key={d.id}>
                    <strong>{d.name}</strong>
                    <span class="agent-env-badge">{d.scope}</span>
                    {d.revoked && <span class="agent-env-badge">Revoked</span>}
                    <span class="agent-changes-spacer" />
                    {!d.revoked && (
                      <button
                        type="button"
                        class="agent-link-btn is-danger"
                        onClick={() => void revoke(d.id)}
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            {notice && <div class="agent-dim">{notice}</div>}
          </div>
        )}

        {tab === "relay" && (
          <div class="agent-env-section" data-testid="remote-relay-tab">
            <div class="agent-dim">
              Connect across NATs without port forwarding using AES-256-GCM
              end-to-end encrypted WebRTC / <code>rtci</code>{" "}
              signaling. The relay only forwards opaque ciphertext.
            </div>
            <div class="agent-env-form">
              <input
                type="url"
                placeholder="wss://relay.your-domain.com (or ws://tailscale-box:8789)"
                value={draft.relayUrl}
                onInput={(e) => {
                  const next = {
                    ...draft,
                    relayUrl: (e.currentTarget as HTMLInputElement).value,
                  };
                  setDraft(next);
                  if (!next.relayUrl || isValidRelayUrl(next.relayUrl)) {
                    props.onChangeConfig(next);
                  }
                }}
              />
            </div>
            {!relayValid && (
              <div class="agent-dim">
                Relay URL must use wss:// (or ws:// on localhost / LAN /
                Tailscale).
              </div>
            )}
            <div class="agent-inbox-card">
              <strong>Self-Host Your Own Relay (1 Command)</strong>
              <code>
                docker run -d --restart unless-stopped -p 8789:8789
                qutty-remote-relay
              </code>
              <code class="agent-dim">
                deno run --allow-net tools/qutty-remote-relay/server.ts
              </code>
            </div>
          </div>
        )}

        {tab === "fleet" && (
          <div class="agent-env-section" data-testid="remote-fleet-tab">
            <div class="agent-env-form">
              <select
                value={draft.leaderRole}
                onChange={(e) => {
                  const next = {
                    ...draft,
                    leaderRole: (e.currentTarget as HTMLSelectElement)
                      .value as LeaderHubRole,
                  };
                  setDraft(next);
                  props.onChangeConfig(next);
                }}
              >
                <option value="standalone">Role: Standalone Machine</option>
                <option value="leader">
                  Role: Personal Leader Hub (Sync Source)
                </option>
                <option value="follower">Role: Follower Machine</option>
              </select>
              {draft.leaderRole === "follower" && (
                <input
                  type="url"
                  placeholder="Leader Hub URL (http://100.x.y.z:4789 or https://…)"
                  value={draft.leaderUrl}
                  onInput={(e) => {
                    const next = {
                      ...draft,
                      leaderUrl: (e.currentTarget as HTMLInputElement).value,
                    };
                    setDraft(next);
                    if (
                      !next.leaderUrl ||
                      isValidRemoteHostUrl(next.leaderUrl, next.allowLanHttp)
                    ) {
                      props.onChangeConfig(next);
                    }
                  }}
                />
              )}
            </div>
            {!leaderUrlValid && (
              <div class="agent-dim">
                Leader URL must be https:// or a private LAN / Tailscale http://
                host.
              </div>
            )}
            <div class="agent-env-row">
              <span>
                Fleet:{" "}
                <strong>
                  {fleetSummary.onlineMachines}/{fleetSummary.totalMachines}
                </strong>{" "}
                online · {fleetSummary.totalTiles} tiles ·{" "}
                {fleetSummary.needsYouCount} Needs You
              </span>
              <span class="agent-changes-spacer" />
              <button
                type="button"
                class="btn-quiet agent-btn"
                onClick={() => {
                  const bundle = props.onExportSyncBundle();
                  void globalThis.navigator?.clipboard?.writeText(bundle).then(
                    () =>
                      setNotice("Copied Settings & Spaces Sync Bundle JSON ✓"),
                    () => {},
                  );
                }}
              >
                Copy Sync Bundle
              </button>
              {props.onOpenRtciAccess && (
                <button
                  type="button"
                  class="btn-quiet agent-btn"
                  onClick={() => {
                    props.onClose();
                    props.onOpenRtciAccess!();
                  }}
                >
                  Open RTCI Access
                </button>
              )}
            </div>

            <div class="agent-env-form">
              <input
                type="text"
                placeholder="Machine name (e.g. Mac Studio)"
                value={peerName}
                onInput={(e) =>
                  setPeerName((e.currentTarget as HTMLInputElement).value)}
              />
              <input
                type="text"
                placeholder="Endpoint (e.g. http://100.64.0.10:4789)"
                value={peerEndpoint}
                onInput={(e) =>
                  setPeerEndpoint((e.currentTarget as HTMLInputElement).value)}
              />
              <select
                value={peerTransport}
                onChange={(e) =>
                  setPeerTransport(
                    (e.currentTarget as HTMLSelectElement)
                      .value as PeerTransportKind,
                  )}
              >
                <option value="tailscale">Tailscale</option>
                <option value="lan">LAN</option>
                <option value="webrtc-rtci">rtci WebRTC</option>
              </select>
              <input
                type="text"
                placeholder="SSH alias (optional)"
                value={peerSsh}
                onInput={(e) =>
                  setPeerSsh((e.currentTarget as HTMLInputElement).value)}
              />
              <button
                type="button"
                class="btn-primary agent-btn"
                onClick={addPeer}
              >
                Add Machine
              </button>
            </div>

            <div class="agent-env-list">
              {props.peers.map((p) => (
                <div class="agent-env-row" key={p.id}>
                  <strong>{p.name}</strong>
                  <span class="agent-env-badge">{p.transport}</span>
                  {p.isLeader && <span class="agent-env-badge">Leader</span>}
                  <code class="agent-dim">{p.endpoint}</code>
                  <span class="agent-changes-spacer" />
                  {!p.isLeader && (
                    <button
                      type="button"
                      class="agent-link-btn"
                      onClick={() =>
                        props.onChangePeers(
                          promotePeerToLeader(props.peers, p.id),
                        )}
                    >
                      Make Leader
                    </button>
                  )}
                  {p.sshAlias && props.onConnectSsh && (
                    <button
                      type="button"
                      class="agent-link-btn"
                      onClick={() => {
                        props.onConnectSsh!(p.sshAlias!);
                        props.onClose();
                      }}
                    >
                      Open Shell
                    </button>
                  )}
                  <button
                    type="button"
                    class="agent-link-btn is-danger"
                    onClick={() =>
                      props.onChangePeers(removeMachinePeer(props.peers, p.id))}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>

            <div class="agent-env-form">
              <input
                type="text"
                placeholder="Paste Sync Bundle JSON from Leader Hub to apply Spaces/MCP/Snooze/Schedules…"
                value={importText}
                onInput={(e) =>
                  setImportText((e.currentTarget as HTMLInputElement).value)}
              />
              <button
                type="button"
                class="btn-quiet agent-btn"
                disabled={!importText.trim()}
                onClick={() => {
                  setNotice(props.onImportSyncBundle(importText));
                  setImportText("");
                }}
              >
                Apply Sync Bundle
              </button>
            </div>
            {notice && <div class="agent-dim">{notice}</div>}
          </div>
        )}
      </div>
    </Modal>
  );
}
