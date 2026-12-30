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
import {
  DEFAULT_REMOTE_ACCESS_POLICY,
  registerRemoteDevice,
  type RemoteAccessPolicy,
  type RemoteDeviceTier,
  resetAllRemoteAccess,
  revokeRemoteDevice,
  sanitizeRemoteAccessPolicy,
  setRemoteDeviceTier,
} from "../lib/remote/device-permissions.ts";
import { isValidRelayUrl } from "../lib/remote/webrtc-signaling.ts";
import {
  type PeerTransportKind,
  promotePeerToLeader,
  type RemoteMachinePeer,
  type RemotePeerTileSummary,
  type RemoteSpawnTileRequest,
  type RemoteTileActionKind,
  type RemoteTileSnapshot,
  removeMachinePeer,
  summarizeFleetPeers,
  type SyncedWorkspaceBundle,
  upsertMachinePeer,
} from "../lib/remote/hub-sync.ts";
import type {
  AgentToolsClient,
  RemoteRelayTransport,
} from "../lib/agent/tools-client.ts";
import type { RemoteTakeoverClient } from "../lib/pty-client.ts";
import type { PtydAttachMode } from "../lib/ptyd/protocol.ts";
import type { RemoteHostSession } from "../lib/ptyd/remote-takeover.ts";
import { type SshTarget, targetLabel } from "../lib/ssh-config.ts";
import type { DiscoveredHost } from "../lib/ssh/termius.ts";
import { Modal } from "./modal.tsx";
import {
  type RemoteTakeoverHostItem,
  RemoteTakeoverPanel,
} from "./remote-takeover-modal.tsx";

export function RemoteModal(props: {
  config: RemoteHostConfig;
  peers: readonly RemoteMachinePeer[];
  agentTools?: AgentToolsClient;
  remoteTakeover?: RemoteTakeoverClient;
  remotePolicy?: {
    load(): Promise<RemoteAccessPolicy>;
    setTier(
      deviceId: string,
      tier: RemoteDeviceTier,
    ): Promise<RemoteAccessPolicy>;
    revoke(deviceId: string): Promise<RemoteAccessPolicy>;
    resetAll(): Promise<RemoteAccessPolicy>;
  };
  takeoverHosts?: readonly RemoteTakeoverHostItem[];
  discoveredHosts?: readonly DiscoveredHost[];
  discoveringHosts?: boolean;
  onRefreshDiscoveredHosts?(): void;
  onAttachRemoteSession?(
    target: SshTarget,
    session: RemoteHostSession,
    mode: PtydAttachMode,
  ): Promise<void> | void;
  onSpawnRemoteShell?(
    target: SshTarget,
    socketPath: string,
    defaultShell?: string,
  ): Promise<void> | void;
  onChangeConfig(next: RemoteHostConfig): void;
  onChangePeers(next: RemoteMachinePeer[]): void;
  onExportSyncBundle(): string;
  onImportSyncBundle(rawJson: string): string;
  onConnectSsh?(alias: string): void;
  onOpenRtciAccess?(): void;
  onClose(): void;
}) {
  const [tab, setTab] = useState<"takeover" | "host" | "relay" | "fleet">(
    props.remoteTakeover ? "takeover" : "host",
  );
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
  const [bearerToken, setBearerToken] = useState("");
  const [inspectedPeerId, setInspectedPeerId] = useState<string | null>(null);
  const [inspectedTiles, setInspectedTiles] = useState<RemotePeerTileSummary[]>(
    [],
  );
  const [selectedTileId, setSelectedTileId] = useState<string | null>(null);
  const [tileSnapshot, setTileSnapshot] = useState<RemoteTileSnapshot | null>(
    null,
  );
  const [remotePromptText, setRemotePromptText] = useState("");
  const [spawnKind, setSpawnKind] = useState<"terminal" | "coding" | "web">(
    "coding",
  );
  const [spawnHarness, setSpawnHarness] = useState("claude");
  const [spawnCwd, setSpawnCwd] = useState("");
  const [spawnUrl, setSpawnUrl] = useState("");
  const [peerRelayUrl, setPeerRelayUrl] = useState("");
  const [peerRelayRoom, setPeerRelayRoom] = useState("");
  const [peerRelaySecret, setPeerRelaySecret] = useState("");
  const [policy, setPolicy] = useState<RemoteAccessPolicy>(() => ({
    ...DEFAULT_REMOTE_ACCESS_POLICY,
    devices: [],
  }));
  const [newDeviceName, setNewDeviceName] = useState("");
  const [newDevicePlatform, setNewDevicePlatform] = useState("iOS");
  const [newDeviceTier, setNewDeviceTier] = useState<RemoteDeviceTier>("full");

  useEffect(() => {
    void props.agentTools?.remoteHostStatus?.().then(setStatus, () => {});
  }, [props.agentTools]);

  useEffect(() => {
    if (!props.remotePolicy) return;
    let alive = true;
    void props.remotePolicy.load().then((loaded) => {
      if (alive) setPolicy(sanitizeRemoteAccessPolicy(loaded));
    }, () => {});
    return () => {
      alive = false;
    };
  }, [props.remotePolicy]);

  const handleSetDeviceTier = async (
    deviceId: string,
    tier: RemoteDeviceTier,
  ) => {
    if (props.remotePolicy) {
      try {
        const next = sanitizeRemoteAccessPolicy(
          await props.remotePolicy.setTier(deviceId, tier),
        );
        if (next.devices.some((d) => d.id === deviceId)) {
          setPolicy(next);
          setNotice(
            `Updated device tier to ${
              tier === "full"
                ? "Full (Can Approve)"
                : "Limited (Monitor & Chat)"
            } ✓`,
          );
          return;
        }
      } catch { /* fall through to local update */ }
    }
    setPolicy((cur) => setRemoteDeviceTier(cur, deviceId, tier));
    setNotice(
      `Updated device tier to ${
        tier === "full" ? "Full (Can Approve)" : "Limited (Monitor & Chat)"
      } ✓`,
    );
  };

  const handleRevokePolicyDevice = async (deviceId: string) => {
    if (props.remotePolicy) {
      try {
        const next = sanitizeRemoteAccessPolicy(
          await props.remotePolicy.revoke(deviceId),
        );
        if (next.devices.some((d) => d.id === deviceId)) {
          setPolicy(next);
          setNotice("Revoked paired device ✓");
          return;
        }
      } catch { /* fall through to local update */ }
    }
    setPolicy((cur) => revokeRemoteDevice(cur, deviceId));
    setNotice("Revoked paired device ✓");
  };

  const handleResetAllRemoteAccess = async () => {
    if (props.remotePolicy) {
      try {
        const next = sanitizeRemoteAccessPolicy(
          await props.remotePolicy.resetAll(),
        );
        setPolicy(next);
        setNotice(
          `Reset all remote access — Epoch #${next.accessEpoch} ✓`,
        );
        return;
      } catch { /* fall through to local reset */ }
    }
    setPolicy((cur) => {
      const next = resetAllRemoteAccess(cur);
      setNotice(`Reset all remote access — Epoch #${next.accessEpoch} ✓`);
      return next;
    });
  };

  const handleAddPolicyDevice = () => {
    const cleanName = newDeviceName.trim();
    if (!cleanName) return;
    const id = `dev-${Date.now().toString(36)}-${policy.devices.length + 1}`;
    setPolicy((cur) =>
      registerRemoteDevice(cur, {
        id,
        name: cleanName,
        platform: newDevicePlatform,
        tier: newDeviceTier,
      })
    );
    setNewDeviceName("");
    setNotice(`Registered ${cleanName} (${newDeviceTier}) ✓`);
  };

  // Poll host status while waiting for mobile SAS pairing confirmations.
  useEffect(() => {
    if (
      !status?.running ||
      (!status.activeTicket && !(status.pendingDevices?.length))
    ) {
      return;
    }
    const timer = setInterval(() => {
      void props.agentTools?.remoteHostStatus?.().then(setStatus, () => {});
    }, 2_000);
    return () => clearInterval(timer);
  }, [
    props.agentTools,
    status?.running,
    Boolean(status?.activeTicket),
    status?.pendingDevices?.length ?? 0,
  ]);

  const relayForPeer = (
    peer: RemoteMachinePeer,
  ): RemoteRelayTransport | undefined => {
    if (peer.relayUrl && peer.relayRoomId && peer.relaySecret) {
      return {
        relayUrl: peer.relayUrl,
        roomId: peer.relayRoomId,
        relaySecret: peer.relaySecret,
      };
    }
    return undefined;
  };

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

  const confirmPending = async (deviceId: string) => {
    if (!props.agentTools?.remoteHostConfirmDevice) return;
    setBusy(true);
    try {
      const st = await props.agentTools.remoteHostConfirmDevice(deviceId);
      setStatus(st);
      setNotice("Confirmed device SAS pairing ✓");
    } finally {
      setBusy(false);
    }
  };

  const rejectPending = async (deviceId: string) => {
    if (!props.agentTools?.remoteHostRejectDevice) return;
    setBusy(true);
    try {
      const st = await props.agentTools.remoteHostRejectDevice(deviceId);
      setStatus(st);
      setNotice("Rejected pending pairing request.");
    } finally {
      setBusy(false);
    }
  };

  const connectRelayNow = async () => {
    if (!props.agentTools?.remoteHostConnectRelay || !draft.relayUrl.trim()) {
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const st = await props.agentTools.remoteHostConnectRelay({
        relayUrl: draft.relayUrl,
      });
      setStatus(st);
      setNotice(
        st.relayConnected
          ? `Connected to E2EE relay (room ${st.relayRoomId ?? "default"}) ✓`
          : st.relayError ?? "Relay did not connect.",
      );
    } finally {
      setBusy(false);
    }
  };

  const syncWithLeaderNow = async () => {
    if (!props.agentTools?.remoteSyncLeader || !draft.leaderUrl.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const localBundle = JSON.parse(
        props.onExportSyncBundle(),
      ) as SyncedWorkspaceBundle;
      const res = await props.agentTools.remoteSyncLeader({
        leaderUrl: draft.leaderUrl,
        bearerToken,
        localBundle,
        allowLanHttp: draft.allowLanHttp,
      });
      if (!res.ok || !res.bundle) {
        setNotice(res.error ?? "Leader sync failed.");
        return;
      }
      setNotice(props.onImportSyncBundle(JSON.stringify(res.bundle)));
    } finally {
      setBusy(false);
    }
  };

  const inspectPeerTiles = async (peer: RemoteMachinePeer) => {
    if (!props.agentTools?.remoteListPeerTiles) return;
    setBusy(true);
    setNotice(null);
    try {
      const relay = relayForPeer(peer);
      const res = await props.agentTools.remoteListPeerTiles({
        peerUrl: peer.endpoint,
        bearerToken,
        allowLanHttp: draft.allowLanHttp,
        ...(relay ? { relay } : {}),
      });
      if (!res.ok) {
        setNotice(res.error ?? "Could not fetch peer tiles.");
        return;
      }
      setInspectedPeerId(peer.id);
      setInspectedTiles(res.tiles ?? []);
      if (
        selectedTileId &&
        !(res.tiles ?? []).some((t) => t.id === selectedTileId)
      ) {
        setSelectedTileId(null);
        setTileSnapshot(null);
      }
      setNotice(
        `Loaded ${(res.tiles ?? []).length} tiles from ${
          res.machineName ?? peer.name
        } ✓`,
      );
    } finally {
      setBusy(false);
    }
  };

  const loadTileSnapshot = async (peer: RemoteMachinePeer, tileId: string) => {
    if (!props.agentTools?.remotePeerTileSnapshot) return;
    setSelectedTileId(tileId);
    setBusy(true);
    try {
      const relay = relayForPeer(peer);
      const res = await props.agentTools.remotePeerTileSnapshot({
        peerUrl: peer.endpoint,
        bearerToken,
        tileId,
        allowLanHttp: draft.allowLanHttp,
        ...(relay ? { relay } : {}),
      });
      if (!res.ok || !res.snapshot) {
        setNotice(res.error ?? "Could not fetch tile snapshot.");
        return;
      }
      setTileSnapshot(res.snapshot);
    } finally {
      setBusy(false);
    }
  };

  const runPeerTileAction = async (
    peer: RemoteMachinePeer,
    tileId: string,
    action: RemoteTileActionKind,
    extra?: { text?: string; requestId?: string; always?: boolean },
  ) => {
    if (!props.agentTools?.remotePeerTileAction) return;
    setBusy(true);
    try {
      const relay = relayForPeer(peer);
      const res = await props.agentTools.remotePeerTileAction({
        peerUrl: peer.endpoint,
        bearerToken,
        request: { tileId, action, ...extra },
        allowLanHttp: draft.allowLanHttp,
        ...(relay ? { relay } : {}),
      });
      if (res.ok) {
        setNotice(`Executed '${action}' on ${peer.name} / ${tileId} ✓`);
        if (action === "close") {
          setSelectedTileId(null);
          setTileSnapshot(null);
        }
        await inspectPeerTiles(peer);
        if (action !== "close" && selectedTileId === tileId) {
          await loadTileSnapshot(peer, tileId);
        }
      } else {
        setNotice(res.error ?? `Action '${action}' failed.`);
      }
    } finally {
      setBusy(false);
    }
  };

  const spawnRemoteTile = async (peer: RemoteMachinePeer) => {
    if (!props.agentTools?.remoteSpawnPeerTile) return;
    setBusy(true);
    setNotice(null);
    try {
      const req: RemoteSpawnTileRequest = {
        kind: spawnKind,
        ...(spawnKind === "coding"
          ? {
            harness: spawnHarness,
            ...(spawnCwd.trim() ? { cwd: spawnCwd.trim() } : {}),
          }
          : {}),
        ...(spawnKind === "terminal" && spawnCwd.trim()
          ? { cwd: spawnCwd.trim() }
          : {}),
        ...(spawnKind === "web" && spawnUrl.trim()
          ? { url: spawnUrl.trim() }
          : {}),
      };
      const relay = relayForPeer(peer);
      const res = await props.agentTools.remoteSpawnPeerTile({
        peerUrl: peer.endpoint,
        bearerToken,
        request: req,
        allowLanHttp: draft.allowLanHttp,
        ...(relay ? { relay } : {}),
      });
      if (res.ok) {
        setNotice(
          `Spawned ${spawnKind} tile${
            res.tileId ? ` (${res.tileId})` : ""
          } on ${peer.name} ✓`,
        );
        await inspectPeerTiles(peer);
      } else {
        setNotice(res.error ?? "Failed to spawn remote tile.");
      }
    } finally {
      setBusy(false);
    }
  };

  const promptPeerTile = async (
    peer: RemoteMachinePeer,
    tile: RemotePeerTileSummary,
  ) => {
    if (!remotePromptText.trim()) return;
    if (tile.kind !== "coding" && props.agentTools?.remotePeerTileAction) {
      await runPeerTileAction(peer, tile.id, "write", {
        text: `${remotePromptText}\r`,
      });
      setRemotePromptText("");
      return;
    }
    if (!props.agentTools?.remoteSendPeerPrompt) return;
    const relay = relayForPeer(peer);
    const res = await props.agentTools.remoteSendPeerPrompt({
      peerUrl: peer.endpoint,
      bearerToken,
      tileId: tile.id,
      text: remotePromptText,
      allowLanHttp: draft.allowLanHttp,
      ...(relay ? { relay } : {}),
    });
    if (res.ok) {
      setNotice(`Sent prompt to ${peer.name} / ${tile.id} ✓`);
      setRemotePromptText("");
      if (selectedTileId === tile.id) {
        await loadTileSnapshot(peer, tile.id);
      }
    } else {
      setNotice(res.error ?? "Failed to send remote prompt.");
    }
  };

  const addPeer = () => {
    if (
      !peerName.trim() ||
      (!peerEndpoint.trim() && peerTransport !== "webrtc-rtci")
    ) return;
    props.onChangePeers(upsertMachinePeer(props.peers, {
      name: peerName,
      os: "macos",
      endpoint: peerEndpoint.trim() || peerRelayUrl.trim(),
      transport: peerTransport,
      online: true,
      isLeader: props.peers.length === 0,
      tiles: [],
      ...(peerSsh.trim() ? { sshAlias: peerSsh.trim() } : {}),
      ...(peerRelayUrl.trim() ? { relayUrl: peerRelayUrl.trim() } : {}),
      ...(peerRelayRoom.trim() ? { relayRoomId: peerRelayRoom.trim() } : {}),
      ...(peerRelaySecret.trim()
        ? { relaySecret: peerRelaySecret.trim() }
        : {}),
    }));
    setPeerName("");
    setPeerEndpoint("");
    setPeerSsh("");
    setPeerRelayUrl("");
    setPeerRelayRoom("");
    setPeerRelaySecret("");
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
            {props.remoteTakeover && (
              <button
                type="button"
                role="tab"
                data-testid="remote-tab-takeover"
                class={`btn-quiet agent-btn${
                  tab === "takeover" ? " is-active" : ""
                }`}
                onClick={() => setTab("takeover")}
              >
                Process Takeover
              </button>
            )}
            <button
              type="button"
              role="tab"
              data-testid="remote-tab-host"
              class={`btn-quiet agent-btn${tab === "host" ? " is-active" : ""}`}
              onClick={() => setTab("host")}
            >
              Mobile PWA & Pairing
            </button>
            <button
              type="button"
              role="tab"
              data-testid="remote-tab-relay"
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
              data-testid="remote-tab-fleet"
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

        {tab === "takeover" && props.onAttachRemoteSession &&
          props.onSpawnRemoteShell && (
          <div class="agent-env-section" data-testid="remote-takeover-tab">
            <RemoteTakeoverPanel
              client={props.remoteTakeover}
              hosts={props.takeoverHosts ?? []}
              discovering={props.discoveringHosts}
              onRefreshHosts={props.onRefreshDiscoveredHosts}
              onAttach={async (target, session, mode) => {
                await props.onAttachRemoteSession?.(target, session, mode);
                props.onClose();
              }}
              onSpawnPersistent={async (target, socketPath, shell) => {
                await props.onSpawnRemoteShell?.(target, socketPath, shell);
                props.onClose();
              }}
              onOpenSsh={props.onConnectSsh
                ? (t) => {
                  props.onConnectSsh?.(targetLabel(t));
                  props.onClose();
                }
                : undefined}
            />
          </div>
        )}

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

            {status?.pendingDevices && status.pendingDevices.length > 0 && (
              <div
                class="agent-inbox-card"
                data-testid="remote-pending-sas-card"
              >
                <strong>
                  Pending SAS Confirmation ({status.pendingDevices.length})
                </strong>
                <div class="agent-dim">
                  Verify the 6-digit SAS code matches the pairing device before
                  approving access.
                </div>
                {status.pendingDevices.map((pd) => (
                  <div class="agent-env-row" key={pd.id}>
                    <strong>{pd.name}</strong>
                    <span class="agent-env-badge">SAS: {pd.sasCode}</span>
                    <span class="agent-env-badge">{pd.scope}</span>
                    {pd.verifiedSignature && (
                      <span class="agent-env-badge is-ok">Ed25519 ✓</span>
                    )}
                    <span class="agent-changes-spacer" />
                    <button
                      type="button"
                      class="btn-primary agent-btn"
                      disabled={busy}
                      onClick={() =>
                        void confirmPending(pd.id)}
                    >
                      Confirm SAS
                    </button>
                    <button
                      type="button"
                      class="btn-quiet agent-btn is-danger"
                      disabled={busy}
                      onClick={() =>
                        void rejectPending(pd.id)}
                    >
                      Reject
                    </button>
                  </div>
                ))}
              </div>
            )}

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

            <section
              class="agent-inbox-card remote-tiers-card"
              data-testid="remote-device-tiers"
            >
              <div class="agent-inbox-card-top">
                <strong>
                  Paired Devices &amp; Permission Tiers ({policy.devices
                    .length})
                </strong>
                <span
                  class="agent-env-badge remote-epoch-badge"
                  data-testid="remote-access-epoch"
                >
                  Epoch #{policy.accessEpoch}
                </span>
                {policy.lastResetAt !== null && (
                  <span class="agent-dim">
                    Reset {new Date(policy.lastResetAt).toLocaleTimeString()}
                  </span>
                )}
                <span class="agent-changes-spacer" />
                <button
                  type="button"
                  class="btn-quiet agent-btn is-danger remote-kill-btn"
                  data-testid="remote-reset-all"
                  onClick={() => void handleResetAllRemoteAccess()}
                >
                  Reset All Remote Access
                </button>
              </div>
              <div class="agent-dim">
                Full devices can approve tool calls, run commands, and update
                Qutty. Limited devices can monitor tiles and chat only.
                Resetting access increments the access epoch and invalidates all
                paired sessions immediately.
              </div>
              <div class="agent-env-form">
                <input
                  type="text"
                  data-testid="remote-device-name-input"
                  placeholder="Pair device name (e.g. iPhone 16 Pro)"
                  value={newDeviceName}
                  onInput={(e) =>
                    setNewDeviceName(
                      (e.currentTarget as HTMLInputElement).value,
                    )}
                />
                <select
                  aria-label="New device platform"
                  value={newDevicePlatform}
                  onChange={(e) =>
                    setNewDevicePlatform(
                      (e.currentTarget as HTMLSelectElement).value,
                    )}
                >
                  <option value="iOS">iOS</option>
                  <option value="Android">Android</option>
                  <option value="macOS">macOS</option>
                  <option value="Web">Web PWA</option>
                </select>
                <select
                  aria-label="New device tier"
                  value={newDeviceTier}
                  onChange={(e) =>
                    setNewDeviceTier(
                      (e.currentTarget as HTMLSelectElement)
                        .value as RemoteDeviceTier,
                    )}
                >
                  <option value="full">Full (Can Approve)</option>
                  <option value="limited">Limited (Monitor &amp; Chat)</option>
                </select>
                <button
                  type="button"
                  class="btn-quiet agent-btn"
                  data-testid="remote-device-add-btn"
                  disabled={!newDeviceName.trim()}
                  onClick={handleAddPolicyDevice}
                >
                  + Add Device
                </button>
              </div>
              {policy.devices.length === 0
                ? (
                  <div class="agent-dim" data-testid="remote-devices-empty">
                    No paired devices in policy. Pair a phone or register a
                    device above.
                  </div>
                )
                : (
                  <div class="agent-env-list">
                    {policy.devices.map((d) => (
                      <div
                        class={`agent-env-row remote-device-row${
                          d.revoked ? " is-revoked" : ""
                        }`}
                        key={d.id}
                        data-testid="remote-device-row"
                        data-device-id={d.id}
                        data-tier={d.tier}
                        data-revoked={d.revoked ? "true" : "false"}
                      >
                        <strong>{d.name}</strong>
                        <span class="agent-env-badge">{d.platform}</span>
                        {d.revoked
                          ? (
                            <span
                              class="remote-tier-badge is-revoked"
                              data-testid="remote-device-revoked-badge"
                            >
                              Revoked
                            </span>
                          )
                          : (
                            <span
                              class={`remote-tier-badge is-${d.tier}`}
                            >
                              {d.tier === "full" ? "Full" : "Limited"}
                            </span>
                          )}
                        <span class="agent-changes-spacer" />
                        <select
                          class="remote-tier-select"
                          data-testid="remote-device-tier-select"
                          aria-label={`Permission tier for ${d.name}`}
                          value={d.tier}
                          disabled={d.revoked === true}
                          onChange={(e) =>
                            void handleSetDeviceTier(
                              d.id,
                              (e.currentTarget as HTMLSelectElement)
                                .value as RemoteDeviceTier,
                            )}
                        >
                          <option value="full">Full (Can Approve)</option>
                          <option value="limited">
                            Limited (Monitor &amp; Chat Only)
                          </option>
                        </select>
                        <button
                          type="button"
                          class="agent-link-btn is-danger"
                          data-testid="remote-device-revoke"
                          disabled={d.revoked === true}
                          onClick={() => void handleRevokePolicyDevice(d.id)}
                        >
                          {d.revoked ? "Revoked" : "Revoke"}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
            </section>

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
              {props.agentTools?.remoteHostConnectRelay && (
                <button
                  type="button"
                  class="btn-primary agent-btn"
                  data-testid="remote-connect-relay-btn"
                  disabled={busy || !draft.relayUrl.trim() || !relayValid}
                  onClick={() => void connectRelayNow()}
                >
                  {status?.relayConnected ? "Reconnect Relay" : "Connect Relay"}
                </button>
              )}
            </div>
            <div class="agent-env-row">
              <span
                class={`agent-env-badge${
                  status?.relayConnected ? " is-ok" : ""
                }`}
              >
                {status?.relayConnected
                  ? `Relay Live · ${status.relayRoomId ?? "room"}`
                  : "Relay Disconnected"}
              </span>
              {status?.relayError && (
                <span class="agent-dim">{status.relayError}</span>
              )}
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
            <div class="agent-env-form">
              <input
                type="password"
                placeholder="Paired device Bearer token (for live Leader Hub sync & remote tiles)"
                value={bearerToken}
                onInput={(e) =>
                  setBearerToken((e.currentTarget as HTMLInputElement).value)}
              />
              {draft.leaderRole === "follower" &&
                props.agentTools?.remoteSyncLeader && (
                <button
                  type="button"
                  class="btn-primary agent-btn"
                  data-testid="remote-sync-leader-btn"
                  disabled={busy || !draft.leaderUrl.trim() || !leaderUrlValid}
                  onClick={() => void syncWithLeaderNow()}
                >
                  Sync with Leader Now
                </button>
              )}
            </div>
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
            {peerTransport === "webrtc-rtci" && (
              <div class="agent-env-form">
                <input
                  type="url"
                  placeholder="E2EE Relay URL (wss://relay…)"
                  value={peerRelayUrl}
                  onInput={(e) =>
                    setPeerRelayUrl(
                      (e.currentTarget as HTMLInputElement).value,
                    )}
                />
                <input
                  type="text"
                  placeholder="Relay Room ID"
                  value={peerRelayRoom}
                  onInput={(e) =>
                    setPeerRelayRoom(
                      (e.currentTarget as HTMLInputElement).value,
                    )}
                />
                <input
                  type="password"
                  placeholder="Relay E2EE Secret"
                  value={peerRelaySecret}
                  onInput={(e) =>
                    setPeerRelaySecret(
                      (e.currentTarget as HTMLInputElement).value,
                    )}
                />
              </div>
            )}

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
                  {props.agentTools?.remoteListPeerTiles && (
                    <button
                      type="button"
                      class="agent-link-btn"
                      onClick={() => void inspectPeerTiles(p)}
                    >
                      Inspect Tiles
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

            {(() => {
              const peerKeys = new Set(
                props.peers.flatMap((p) => [
                  p.name.toLowerCase(),
                  p.endpoint.toLowerCase(),
                  ...(p.sshAlias ? [p.sshAlias.toLowerCase()] : []),
                ]),
              );
              const tsPeers = (props.discoveredHosts ?? []).filter((d) =>
                d.provider === "tailscale" &&
                !peerKeys.has(d.alias.toLowerCase()) &&
                !peerKeys.has(d.hostName.toLowerCase())
              );
              if (tsPeers.length === 0 && !props.onRefreshDiscoveredHosts) {
                return null;
              }
              return (
                <div class="agent-inbox-card" data-testid="remote-ts-peers">
                  <div class="agent-inbox-card-top">
                    <strong>
                      Tailscale Peers Detected ({tsPeers.length})
                    </strong>
                    <span class="agent-changes-spacer" />
                    {props.onRefreshDiscoveredHosts && (
                      <button
                        type="button"
                        class="btn-quiet agent-btn"
                        disabled={props.discoveringHosts}
                        onClick={props.onRefreshDiscoveredHosts}
                      >
                        {props.discoveringHosts
                          ? "Scanning…"
                          : "Rescan Tailscale"}
                      </button>
                    )}
                  </div>
                  {tsPeers.length === 0
                    ? (
                      <div class="agent-dim">
                        No additional Tailscale machines found on this tailnet.
                      </div>
                    )
                    : (
                      tsPeers.slice(0, 8).map((d) => {
                        const osGuess = d.detail?.toLowerCase().includes("mac")
                          ? "macos"
                          : d.detail?.toLowerCase().includes("win")
                          ? "windows"
                          : "linux";
                        return (
                          <div
                            class="agent-env-row"
                            key={`ts:${d.alias}:${d.hostName}`}
                          >
                            <span
                              class={`rtk-dot${
                                d.state === "online"
                                  ? " is-online"
                                  : " is-offline"
                              }`}
                            />
                            <strong>{d.alias}</strong>
                            <code class="agent-dim">{d.hostName}</code>
                            {d.detail && (
                              <span class="agent-dim">{d.detail}</span>
                            )}
                            <span class="agent-changes-spacer" />
                            <button
                              type="button"
                              class="agent-link-btn"
                              onClick={() => {
                                props.onChangePeers(
                                  upsertMachinePeer(props.peers, {
                                    name: d.alias,
                                    os: osGuess,
                                    endpoint: `http://${d.hostName}:4789`,
                                    transport: "tailscale",
                                    online: d.state === "online",
                                    isLeader: props.peers.length === 0,
                                    tiles: [],
                                    sshAlias: d.hostName,
                                  }),
                                );
                                setNotice(
                                  `Added Tailscale peer ${d.alias} to Fleet ✓`,
                                );
                              }}
                            >
                              + Add to Fleet
                            </button>
                          </div>
                        );
                      })
                    )}
                </div>
              );
            })()}

            {inspectedPeerId && (() => {
              const peer = props.peers.find((p) => p.id === inspectedPeerId);
              if (!peer) return null;
              const statusLabel = (s: RemotePeerTileSummary["status"]) =>
                s === "working"
                  ? "Running"
                  : s === "needs"
                  ? "Waiting for Approval"
                  : s === "review"
                  ? "Review"
                  : "Idle";
              const selectedTile = inspectedTiles.find((t) =>
                t.id === selectedTileId
              );
              const pendingApprovals = tileSnapshot?.pendingApprovals?.length
                ? tileSnapshot.pendingApprovals
                : selectedTile?.pendingApproval
                ? [selectedTile.pendingApproval]
                : [];
              return (
                <div class="agent-inbox-card" data-testid="remote-peer-tiles">
                  <div class="agent-inbox-card-top">
                    <strong>
                      {peer.name} · Remote Tiles ({inspectedTiles.length})
                    </strong>
                    <span class="agent-changes-spacer" />
                    <button
                      type="button"
                      class="btn-quiet agent-btn"
                      disabled={busy}
                      onClick={() =>
                        void inspectPeerTiles(peer)}
                    >
                      Refresh
                    </button>
                  </div>

                  {props.agentTools?.remoteSpawnPeerTile && (
                    <div
                      class="agent-env-form"
                      data-testid="remote-spawn-tile-form"
                    >
                      <select
                        value={spawnKind}
                        onChange={(e) =>
                          setSpawnKind(
                            (e.currentTarget as HTMLSelectElement).value as
                              | "terminal"
                              | "coding"
                              | "web",
                          )}
                      >
                        <option value="coding">Coding Agent</option>
                        <option value="terminal">Terminal</option>
                        <option value="web">Web Tile</option>
                      </select>
                      {spawnKind === "coding" && (
                        <select
                          value={spawnHarness}
                          onChange={(e) =>
                            setSpawnHarness(
                              (e.currentTarget as HTMLSelectElement).value,
                            )}
                        >
                          <option value="claude">Claude Code</option>
                          <option value="codex">Codex</option>
                          <option value="acp">ACP Agent</option>
                          <option value="ollama">Ollama</option>
                        </select>
                      )}
                      {spawnKind !== "web"
                        ? (
                          <input
                            type="text"
                            placeholder="Remote folder (optional, e.g. ~/src/app)"
                            value={spawnCwd}
                            onInput={(e) =>
                              setSpawnCwd(
                                (e.currentTarget as HTMLInputElement).value,
                              )}
                          />
                        )
                        : (
                          <input
                            type="url"
                            placeholder="URL (https://…)"
                            value={spawnUrl}
                            onInput={(e) =>
                              setSpawnUrl(
                                (e.currentTarget as HTMLInputElement).value,
                              )}
                          />
                        )}
                      <button
                        type="button"
                        class="btn-primary agent-btn"
                        disabled={busy}
                        onClick={() => void spawnRemoteTile(peer)}
                      >
                        + Spawn Tile
                      </button>
                    </div>
                  )}

                  {inspectedTiles.length === 0 && (
                    <div class="agent-dim">No active tiles on this peer.</div>
                  )}

                  {inspectedTiles.map((t) => (
                    <div class="agent-env-row" key={t.id}>
                      <strong>{t.title}</strong>
                      <span class="agent-env-badge">{t.kind}</span>
                      <span
                        class={`agent-env-badge${
                          t.status === "working" ? " is-ok" : ""
                        }`}
                      >
                        {statusLabel(t.status)}
                      </span>
                      {t.harness && <span class="agent-dim">{t.harness}</span>}
                      <span class="agent-changes-spacer" />
                      {t.pendingApproval && (
                        <>
                          <button
                            type="button"
                            class="btn-primary agent-btn"
                            disabled={busy}
                            onClick={() =>
                              void runPeerTileAction(peer, t.id, "approve", {
                                requestId: t.pendingApproval!.requestId,
                              })}
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            class="agent-link-btn is-danger"
                            disabled={busy}
                            onClick={() =>
                              void runPeerTileAction(peer, t.id, "deny", {
                                requestId: t.pendingApproval!.requestId,
                              })}
                          >
                            Deny
                          </button>
                        </>
                      )}
                      {props.agentTools?.remotePeerTileSnapshot && (
                        <button
                          type="button"
                          class="agent-link-btn"
                          onClick={() => void loadTileSnapshot(peer, t.id)}
                        >
                          {selectedTileId === t.id ? "Inspecting" : "Inspect"}
                        </button>
                      )}
                      {props.agentTools?.remotePeerTileAction && (
                        <>
                          <button
                            type="button"
                            class="agent-link-btn"
                            onClick={() =>
                              void runPeerTileAction(peer, t.id, "focus")}
                          >
                            Focus
                          </button>
                          <button
                            type="button"
                            class="agent-link-btn"
                            onClick={() =>
                              void runPeerTileAction(peer, t.id, "interrupt")}
                          >
                            Interrupt
                          </button>
                          <button
                            type="button"
                            class="agent-link-btn is-danger"
                            onClick={() =>
                              void runPeerTileAction(peer, t.id, "close")}
                          >
                            Close
                          </button>
                        </>
                      )}
                    </div>
                  ))}

                  {selectedTileId && tileSnapshot && (
                    <div
                      class="agent-inbox-card"
                      data-testid="remote-tile-inspector"
                    >
                      <div class="agent-inbox-card-top">
                        <strong>
                          Live Inspector · {tileSnapshot.title} (
                          {tileSnapshot.kind})
                        </strong>
                        {tileSnapshot.cwd && (
                          <code class="agent-dim">{tileSnapshot.cwd}</code>
                        )}
                        <span class="agent-changes-spacer" />
                        <button
                          type="button"
                          class="btn-quiet agent-btn"
                          disabled={busy}
                          onClick={() =>
                            void loadTileSnapshot(peer, selectedTileId)}
                        >
                          Refresh Snapshot
                        </button>
                      </div>

                      {pendingApprovals.map((pa) => (
                        <div class="agent-env-row" key={pa.requestId}>
                          <strong>Approval Needed: {pa.toolName}</strong>
                          <code class="agent-dim">{pa.summary}</code>
                          <span class="agent-changes-spacer" />
                          <button
                            type="button"
                            class="btn-primary agent-btn"
                            disabled={busy}
                            onClick={() =>
                              void runPeerTileAction(
                                peer,
                                selectedTileId,
                                "approve",
                                { requestId: pa.requestId },
                              )}
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            class="btn-quiet agent-btn"
                            disabled={busy}
                            onClick={() =>
                              void runPeerTileAction(
                                peer,
                                selectedTileId,
                                "approve",
                                { requestId: pa.requestId, always: true },
                              )}
                          >
                            Always
                          </button>
                          <button
                            type="button"
                            class="btn-quiet agent-btn is-danger"
                            disabled={busy}
                            onClick={() =>
                              void runPeerTileAction(
                                peer,
                                selectedTileId,
                                "deny",
                                { requestId: pa.requestId },
                              )}
                          >
                            Deny
                          </button>
                        </div>
                      ))}

                      {tileSnapshot.url && (
                        <div class="agent-dim">URL: {tileSnapshot.url}</div>
                      )}
                      {tileSnapshot.diffs && tileSnapshot.diffs.length > 0 && (
                        <div class="agent-dim">
                          Edited files: {tileSnapshot.diffs.join(", ")}
                        </div>
                      )}
                      {tileSnapshot.messages &&
                          tileSnapshot.messages.length > 0
                        ? (
                          <div class="agent-env-list">
                            {tileSnapshot.messages.slice(-8).map((m) => (
                              <div class="agent-dim" key={m.id}>
                                <strong>[{m.role}]</strong> {m.text}
                              </div>
                            ))}
                          </div>
                        )
                        : tileSnapshot.lines && tileSnapshot.lines.length > 0
                        ? (
                          <code class="agent-dim">
                            {tileSnapshot.lines.slice(-12).join("\n")}
                          </code>
                        )
                        : (
                          <div class="agent-dim">
                            No recent output captured yet.
                          </div>
                        )}

                      <div class="agent-env-form">
                        <input
                          type="text"
                          placeholder={tileSnapshot.kind === "coding"
                            ? "Send prompt to remote Coding agent…"
                            : "Send input line to remote terminal (full scope)…"}
                          value={remotePromptText}
                          onInput={(e) =>
                            setRemotePromptText(
                              (e.currentTarget as HTMLInputElement).value,
                            )}
                        />
                        <button
                          type="button"
                          class="btn-primary agent-btn"
                          disabled={busy || !remotePromptText.trim()}
                          onClick={() => {
                            if (selectedTile) {
                              void promptPeerTile(peer, selectedTile);
                            }
                          }}
                        >
                          {tileSnapshot.kind === "coding"
                            ? "Send Prompt"
                            : "Send Input"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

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
            <section
              class="agent-inbox-card remote-tiers-card"
              data-testid="remote-device-tiers"
            >
              <div class="agent-inbox-card-top">
                <strong>
                  Paired Devices &amp; Permission Tiers ({policy.devices
                    .length})
                </strong>
                <span
                  class="agent-env-badge remote-epoch-badge"
                  data-testid="remote-access-epoch"
                >
                  Epoch #{policy.accessEpoch}
                </span>
                {policy.lastResetAt !== null && (
                  <span class="agent-dim">
                    Reset {new Date(policy.lastResetAt).toLocaleTimeString()}
                  </span>
                )}
                <span class="agent-changes-spacer" />
                <button
                  type="button"
                  class="btn-quiet agent-btn is-danger remote-kill-btn"
                  data-testid="remote-reset-all"
                  onClick={() => void handleResetAllRemoteAccess()}
                >
                  Reset All Remote Access
                </button>
              </div>
              <div class="agent-dim">
                Full devices can approve tool calls, run commands, and update
                Qutty. Limited devices can monitor tiles and chat only.
                Resetting access increments the access epoch and invalidates all
                paired sessions immediately.
              </div>
              <div class="agent-env-form">
                <input
                  type="text"
                  data-testid="remote-device-name-input"
                  placeholder="Pair device name (e.g. iPhone 16 Pro)"
                  value={newDeviceName}
                  onInput={(e) =>
                    setNewDeviceName(
                      (e.currentTarget as HTMLInputElement).value,
                    )}
                />
                <select
                  aria-label="New device platform"
                  value={newDevicePlatform}
                  onChange={(e) =>
                    setNewDevicePlatform(
                      (e.currentTarget as HTMLSelectElement).value,
                    )}
                >
                  <option value="iOS">iOS</option>
                  <option value="Android">Android</option>
                  <option value="macOS">macOS</option>
                  <option value="Web">Web PWA</option>
                </select>
                <select
                  aria-label="New device tier"
                  value={newDeviceTier}
                  onChange={(e) =>
                    setNewDeviceTier(
                      (e.currentTarget as HTMLSelectElement)
                        .value as RemoteDeviceTier,
                    )}
                >
                  <option value="full">Full (Can Approve)</option>
                  <option value="limited">Limited (Monitor &amp; Chat)</option>
                </select>
                <button
                  type="button"
                  class="btn-quiet agent-btn"
                  data-testid="remote-device-add-btn"
                  disabled={!newDeviceName.trim()}
                  onClick={handleAddPolicyDevice}
                >
                  + Add Device
                </button>
              </div>
              {policy.devices.length === 0
                ? (
                  <div class="agent-dim" data-testid="remote-devices-empty">
                    No paired devices in policy. Pair a phone or register a
                    device above.
                  </div>
                )
                : (
                  <div class="agent-env-list">
                    {policy.devices.map((d) => (
                      <div
                        class={`agent-env-row remote-device-row${
                          d.revoked ? " is-revoked" : ""
                        }`}
                        key={d.id}
                        data-testid="remote-device-row"
                        data-device-id={d.id}
                        data-tier={d.tier}
                        data-revoked={d.revoked ? "true" : "false"}
                      >
                        <strong>{d.name}</strong>
                        <span class="agent-env-badge">{d.platform}</span>
                        {d.revoked
                          ? (
                            <span
                              class="remote-tier-badge is-revoked"
                              data-testid="remote-device-revoked-badge"
                            >
                              Revoked
                            </span>
                          )
                          : (
                            <span
                              class={`remote-tier-badge is-${d.tier}`}
                            >
                              {d.tier === "full" ? "Full" : "Limited"}
                            </span>
                          )}
                        <span class="agent-changes-spacer" />
                        <select
                          class="remote-tier-select"
                          data-testid="remote-device-tier-select"
                          aria-label={`Permission tier for ${d.name}`}
                          value={d.tier}
                          disabled={d.revoked === true}
                          onChange={(e) =>
                            void handleSetDeviceTier(
                              d.id,
                              (e.currentTarget as HTMLSelectElement)
                                .value as RemoteDeviceTier,
                            )}
                        >
                          <option value="full">Full (Can Approve)</option>
                          <option value="limited">
                            Limited (Monitor &amp; Chat Only)
                          </option>
                        </select>
                        <button
                          type="button"
                          class="agent-link-btn is-danger"
                          data-testid="remote-device-revoke"
                          disabled={d.revoked === true}
                          onClick={() => void handleRevokePolicyDevice(d.id)}
                        >
                          {d.revoked ? "Revoked" : "Revoke"}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
            </section>

            {notice && <div class="agent-dim">{notice}</div>}
          </div>
        )}
      </div>
    </Modal>
  );
}
