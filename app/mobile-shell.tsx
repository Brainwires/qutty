"use client";

// Touch-first Qutty Mobile remote workspace shell for iOS & Android (Capacitor + Denext OTA).
//
// Connects to paired desktop Qutty workstations over Qutty's Personal Leader Hub and E2EE
// `qutty-relay` WebRTC/WebSocket bridge, surfaces live agent "Needs You" prompts, quick-launches
// SSH/VNC/RTCI hosts, and lets tablet/foldable users switch into the full tiling workspace.

import { useEffect, useMemo, useState } from "denext";
import {
  applyMobileOtaUpdate,
  detectMobilePlatform,
  initMobileShellRuntime,
  inspectMobileOta,
  mobileHaptic,
  type MobileOtaInfo,
  parseQuttyDeepLink,
  type QuttyMobileDeepLink,
  verifyMobileBiometric,
} from "../lib/mobile/runtime.ts";
import {
  loadMachinePeers,
  promotePeerToLeader,
  type RemoteMachinePeer,
  removeMachinePeer,
  saveMachinePeers,
  summarizeFleetPeers,
  upsertMachinePeer,
} from "../lib/remote/hub-sync.ts";
import { isValidRelayUrl } from "../lib/remote/webrtc-signaling.ts";

type MobileTab = "fleet" | "inbox" | "remote" | "companion" | "settings";

const DEFAULT_OTA_BASE_URL = "https://qutty.org/ota/mobile";
const OTA_URL_KEY = "qutty.mobile.otaUrl.v1";
const BIOMETRIC_LOCK_KEY = "qutty.mobile.biometricLock.v1";

export interface MobileShellProps {
  onOpenFullWorkspace(): void;
}

export function MobileShell(props: MobileShellProps) {
  const platform = useMemo(() => detectMobilePlatform(), []);
  const [tab, setTab] = useState<MobileTab>("fleet");
  const [peers, setPeers] = useState<RemoteMachinePeer[]>(() =>
    loadMachinePeers()
  );
  const [pairName, setPairName] = useState("");
  const [pairEndpoint, setPairEndpoint] = useState("");
  const [pairNotice, setPairNotice] = useState("");
  const [deepLinkNotice, setDeepLinkNotice] = useState("");
  const [otaUrl, setOtaUrl] = useState(() => {
    try {
      return localStorage.getItem(OTA_URL_KEY) || DEFAULT_OTA_BASE_URL;
    } catch {
      return DEFAULT_OTA_BASE_URL;
    }
  });
  const [ota, setOta] = useState<MobileOtaInfo | null>(null);
  const [otaBusy, setOtaBusy] = useState(false);
  const [otaMsg, setOtaMsg] = useState("");
  const [biometricLock, setBiometricLock] = useState(() => {
    try {
      return localStorage.getItem(BIOMETRIC_LOCK_KEY) === "1";
    } catch {
      return false;
    }
  });

  const handleIncomingDeepLink = (link: QuttyMobileDeepLink) => {
    if (link.kind === "pair" && link.relayUrl) {
      setPairEndpoint(link.relayUrl);
      setPairName(link.host || "Paired Workstation");
      setTab("fleet");
      setDeepLinkNotice(
        `Ready to pair via ${link.relayUrl}${
          link.roomId ? ` (room ${link.roomId})` : ""
        }`,
      );
      mobileHaptic("success");
      return;
    }
    if (link.kind === "remote") {
      setTab("remote");
      setDeepLinkNotice(
        link.host ? `Opening remote target ${link.host}` : "Opened remote link",
      );
      return;
    }
    if (link.kind === "agent") {
      setTab("inbox");
      setDeepLinkNotice(
        link.tileId
          ? `Focused agent tile ${link.tileId}`
          : "Opened agent inbox",
      );
    }
  };

  useEffect(() => {
    const cleanup = initMobileShellRuntime({
      onDeepLinkUrl: handleIncomingDeepLink,
      onAndroidBack: () => {
        if (tab !== "fleet") {
          setTab("fleet");
          return true;
        }
        return false;
      },
    });
    void inspectMobileOta().then(setOta);
    return cleanup;
  }, [tab]);

  const summary = useMemo(() => summarizeFleetPeers(peers), [peers]);
  const leader = useMemo(() => peers.find((p) => p.isLeader) ?? peers[0], [
    peers,
  ]);

  const updatePeers = (next: RemoteMachinePeer[]) => {
    setPeers(next);
    saveMachinePeers(next);
  };

  const addPeer = () => {
    const endpoint = pairEndpoint.trim();
    if (!endpoint) {
      setPairNotice(
        "Enter a qutty-relay wss:// URL, Tailscale host, or paste a qutty://pair link.",
      );
      return;
    }
    if (endpoint.startsWith("qutty://")) {
      handleIncomingDeepLink(parseQuttyDeepLink(endpoint));
      return;
    }
    if (!isValidRelayUrl(endpoint) && !endpoint.includes(".")) {
      setPairNotice(
        "Use a wss:// relay URL, LAN ws:// address, or a .ts.net / hostname.",
      );
      return;
    }
    const transport = endpoint.includes(".ts.net")
      ? "tailscale"
      : endpoint.startsWith("wss://")
      ? "webrtc-rtci"
      : "lan";
    const next = upsertMachinePeer(peers, {
      name: pairName.trim() || "Workstation",
      os: "macos",
      endpoint,
      transport,
      online: true,
      isLeader: peers.length === 0,
      tiles: [],
    });
    updatePeers(next);
    setPairName("");
    setPairEndpoint("");
    setPairNotice(
      "Workstation paired — multiplexed through your Personal Leader Hub.",
    );
    mobileHaptic("success");
  };

  const switchTab = (next: MobileTab) => {
    mobileHaptic("selection");
    setTab(next);
  };

  const runOtaCheck = async () => {
    setOtaBusy(true);
    setOtaMsg("");
    try {
      try {
        localStorage.setItem(OTA_URL_KEY, otaUrl.trim());
      } catch { /* ignore */ }
      const info = await inspectMobileOta(otaUrl);
      setOta(info);
      setOtaMsg(
        info.error
          ? info.error
          : info.updateAvailable
          ? `UI update ${
            info.pendingVersion ?? ""
          } ready to install over the air.`
          : info.supported
          ? "UI is up to date for this native binary."
          : "Running in web preview — OTA updates apply inside the iOS / Android app.",
      );
    } finally {
      setOtaBusy(false);
    }
  };

  const runOtaApply = async () => {
    setOtaBusy(true);
    setOtaMsg("");
    try {
      const res = await applyMobileOtaUpdate(otaUrl, ota?.pendingVersion);
      setOtaMsg(
        res.ok
          ? "Update applied! Reloading UI…"
          : res.error ?? "Could not apply OTA update.",
      );
    } finally {
      setOtaBusy(false);
    }
  };

  const toggleBiometric = async () => {
    if (!biometricLock) {
      const ok = await verifyMobileBiometric(
        "Protect paired Qutty workstations and remote keys",
      );
      if (!ok) return;
    }
    const next = !biometricLock;
    setBiometricLock(next);
    try {
      localStorage.setItem(BIOMETRIC_LOCK_KEY, next ? "1" : "0");
    } catch { /* ignore */ }
    mobileHaptic("light");
  };

  const needsTiles = useMemo(
    () =>
      peers.flatMap((p) =>
        p.tiles
          .filter((t) => t.status === "needs" || t.status === "working")
          .map((t) => ({ peer: p, tile: t }))
      ),
    [peers],
  );

  return (
    <div
      class="qm-shell"
      data-testid="qutty-mobile-shell"
      data-platform={platform}
    >
      <header class="qm-header">
        <div class="qm-brand">
          <span class="qm-brand-dot" aria-hidden="true" />
          <div>
            <h1 class="qm-title">Qutty Mobile</h1>
            <p class="qm-sub">
              {leader
                ? `Leader: ${leader.name} · ${summary.onlineMachines}/${summary.totalMachines} online`
                : "E2EE Remote Control · No account required"}
            </p>
          </div>
        </div>
        <button
          type="button"
          class="qm-btn-ghost"
          data-testid="qm-open-desktop-workspace"
          onClick={() => {
            mobileHaptic("light");
            props.onOpenFullWorkspace();
          }}
        >
          Full Workspace
        </button>
      </header>

      {deepLinkNotice && (
        <div class="qm-banner" role="status">
          <span>{deepLinkNotice}</span>
          <button
            type="button"
            class="qm-banner-close"
            onClick={() => setDeepLinkNotice("")}
            aria-label="Dismiss notice"
          >
            ×
          </button>
        </div>
      )}

      <main class="qm-main">
        {tab === "fleet" && (
          <section class="qm-section" data-testid="qm-pane-fleet">
            <div class="qm-metrics">
              <div class="qm-metric">
                <strong>{summary.onlineMachines}</strong>
                <span>Machines</span>
              </div>
              <div class="qm-metric">
                <strong>{summary.totalTiles}</strong>
                <span>Live Tiles</span>
              </div>
              <div class="qm-metric is-accent">
                <strong>{summary.needsYouCount}</strong>
                <span>Needs You</span>
              </div>
            </div>

            <div class="qm-card">
              <div class="qm-card-head">
                <h2>Pair a Desktop Workstation</h2>
                <span class="qm-pill">E2EE · 1 Socket</span>
              </div>
              <p class="qm-hint">
                Connect once to your always-on Personal Leader Hub (LAN,
                Tailscale, or self-hosted{" "}
                <code>qutty-relay</code>) instead of juggling 20 WebSockets over
                cellular.
              </p>
              <div class="qm-form">
                <input
                  type="text"
                  class="qm-input"
                  placeholder="Workstation name (e.g. Mac mini)"
                  value={pairName}
                  onInput={(e) =>
                    setPairName((e.target as HTMLInputElement).value)}
                />
                <input
                  type="text"
                  class="qm-input"
                  placeholder="wss://relay.example.com or qutty://pair?..."
                  value={pairEndpoint}
                  onInput={(e) =>
                    setPairEndpoint((e.target as HTMLInputElement).value)}
                />
                <button
                  type="button"
                  class="qm-btn-primary"
                  data-testid="qm-pair-submit"
                  onClick={addPeer}
                >
                  Pair Workstation
                </button>
                {pairNotice && <p class="qm-note">{pairNotice}</p>}
              </div>
            </div>

            <div class="qm-list">
              {peers.length === 0
                ? (
                  <div class="qm-empty">
                    No paired workstations yet. Open Qutty on your Mac, Linux,
                    or Windows machine → <strong>Remote Control</strong>{" "}
                    to copy a pairing link or relay address.
                  </div>
                )
                : peers.map((peer) => (
                  <article key={peer.id} class="qm-card qm-peer-card">
                    <div class="qm-card-head">
                      <div>
                        <strong>{peer.name}</strong>
                        <span class="qm-meta">
                          {peer.transport} · {peer.endpoint}
                        </span>
                      </div>
                      {peer.isLeader
                        ? <span class="qm-pill is-leader">Leader</span>
                        : (
                          <button
                            type="button"
                            class="qm-btn-ghost"
                            onClick={() =>
                              updatePeers(promotePeerToLeader(peers, peer.id))}
                          >
                            Make Leader
                          </button>
                        )}
                    </div>
                    <div class="qm-peer-actions">
                      <button
                        type="button"
                        class="qm-btn-primary"
                        onClick={props.onOpenFullWorkspace}
                      >
                        Open Tiles ({peer.tiles.length})
                      </button>
                      <button
                        type="button"
                        class="qm-btn-ghost"
                        onClick={() =>
                          updatePeers(removeMachinePeer(peers, peer.id))}
                      >
                        Remove
                      </button>
                    </div>
                  </article>
                ))}
            </div>
          </section>
        )}

        {tab === "inbox" && (
          <section class="qm-section" data-testid="qm-pane-inbox">
            <div class="qm-card">
              <div class="qm-card-head">
                <h2>Needs You &amp; Active Agents</h2>
                <span class="qm-pill">{needsTiles.length} active</span>
              </div>
              {needsTiles.length === 0
                ? (
                  <p class="qm-hint">
                    All clear — no coding agents are waiting for approval or
                    input across your paired machines.
                  </p>
                )
                : (
                  <div class="qm-list">
                    {needsTiles.map(({ peer, tile }) => (
                      <div key={`${peer.id}:${tile.id}`} class="qm-inbox-row">
                        <div>
                          <strong>{tile.title}</strong>
                          <span class="qm-meta">
                            {peer.name} · {tile.kind} · {tile.status}
                          </span>
                        </div>
                        <button
                          type="button"
                          class="qm-btn-primary"
                          onClick={props.onOpenFullWorkspace}
                        >
                          Open
                        </button>
                      </div>
                    ))}
                  </div>
                )}
            </div>
          </section>
        )}

        {tab === "remote" && (
          <section class="qm-section" data-testid="qm-pane-remote">
            <div class="qm-card">
              <div class="qm-card-head">
                <h2>Remote Connections</h2>
                <span class="qm-pill">SSH · VNC · RTCI</span>
              </div>
              <p class="qm-hint">
                Jump into saved SSH hosts, VNC/RDP desktops, or RTCI Access
                peers with touch gestures and hardware keyboard support.
              </p>
              <button
                type="button"
                class="qm-btn-primary"
                onClick={props.onOpenFullWorkspace}
              >
                Open Full Remote Workspace
              </button>
            </div>
          </section>
        )}

        {tab === "companion" && (
          <section class="qm-section" data-testid="qm-pane-companion">
            <div class="qm-card">
              <div class="qm-card-head">
                <h2>AI Companion</h2>
                <span class="qm-pill">Harness Synced</span>
              </div>
              <p class="qm-hint">
                Chat with your Companion or dispatch tasks to your paired
                desktop coding harnesses (Claude Code, Codex, Antigravity,
                Gemini CLI, OpenCode) using your own official subscriptions.
              </p>
              <button
                type="button"
                class="qm-btn-primary"
                onClick={props.onOpenFullWorkspace}
              >
                Launch Companion Workspace
              </button>
            </div>
          </section>
        )}

        {tab === "settings" && (
          <section class="qm-section" data-testid="qm-pane-settings">
            <div class="qm-card">
              <div class="qm-card-head">
                <h2>Over-the-Air UI Updates (Denext OTA)</h2>
                <span class="qm-pill">
                  {ota?.supported ? platform.toUpperCase() : "Web Preview"}
                </span>
              </div>
              <p class="qm-hint">
                UI updates apply instantly over the air whenever the native
                Swift/Kotlin fingerprint matches—no waiting for App Store or
                Google Play binary review.
              </p>
              <div class="qm-form">
                <input
                  type="url"
                  class="qm-input"
                  value={otaUrl}
                  onInput={(e) =>
                    setOtaUrl((e.target as HTMLInputElement).value)}
                  placeholder="https://qutty.org/ota/mobile"
                />
                <div class="qm-peer-actions">
                  <button
                    type="button"
                    class="qm-btn-primary"
                    disabled={otaBusy}
                    onClick={() =>
                      void runOtaCheck()}
                  >
                    {otaBusy ? "Checking…" : "Check for UI Update"}
                  </button>
                  {ota?.updateAvailable && (
                    <button
                      type="button"
                      class="qm-btn-ghost"
                      disabled={otaBusy}
                      onClick={() => void runOtaApply()}
                    >
                      Apply Now
                    </button>
                  )}
                </div>
                {ota?.runningVersion && (
                  <p class="qm-meta">Running UI build: {ota.runningVersion}</p>
                )}
                {otaMsg && <p class="qm-note">{otaMsg}</p>}
              </div>
            </div>

            <div class="qm-card">
              <div class="qm-card-head">
                <h2>Device Security</h2>
                <button
                  type="button"
                  class={biometricLock ? "qm-btn-primary" : "qm-btn-ghost"}
                  onClick={() => void toggleBiometric()}
                >
                  {biometricLock ? "Biometric Lock On" : "Enable Biometrics"}
                </button>
              </div>
              <p class="qm-hint">
                Require Face ID, Touch ID, or Android Biometrics before opening
                paired workstation sessions or SSH credentials.
              </p>
            </div>
          </section>
        )}
      </main>

      <nav class="qm-tabbar" aria-label="Qutty Mobile navigation">
        {(
          [
            ["fleet", "Fleet"],
            ["inbox", "Agents"],
            ["remote", "Remote"],
            ["companion", "Companion"],
            ["settings", "Settings"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            class={`qm-tab${tab === id ? " is-active" : ""}`}
            data-testid={`qm-tab-${id}`}
            onClick={() => switchTab(id)}
          >
            <span>{label}</span>
            {id === "inbox" && summary.needsYouCount > 0 && (
              <span class="qm-badge">{summary.needsYouCount}</span>
            )}
          </button>
        ))}
      </nav>
    </div>
  );
}
