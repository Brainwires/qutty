"use client";

// Touch-first Qutty Mobile remote workspace shell for iOS & Android (Capacitor + Denext OTA).
//
// Connects to paired desktop Qutty workstations over Qutty's Personal Leader Hub and E2EE
// `qutty-relay` WebRTC/WebSocket bridge, surfaces live agent "Needs You" prompts, quick-launches
// SSH/VNC/RTCI hosts, and lets tablet/foldable users switch into the full tiling workspace.

import { useEffect, useMemo, useRef, useState } from "denext";
import {
  applyMobileOtaUpdate,
  deleteMobilePeerSecret,
  detectMobilePlatform,
  initMobileShellRuntime,
  inspectMobileOta,
  isValidMobilePeerEndpoint,
  loadMobilePeerSecret,
  mobileHaptic,
  type MobileOtaInfo,
  onMobileAppStateChange,
  parseQuttyDeepLink,
  type QuttyMobileDeepLink,
  redactPeerEndpoint,
  sanitizePeersForStorage,
  saveMobilePeerSecret,
  setMobilePrivacyScreen,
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
import { QUTTY_MOBILE_OTA_FEED_URL } from "../lib/updates/config.ts";

type MobileTab = "fleet" | "inbox" | "remote" | "companion" | "settings";

const DEFAULT_OTA_BASE_URL = QUTTY_MOBILE_OTA_FEED_URL;
const OTA_URL_KEY = "qutty.mobile.otaUrl.v1";
const BIOMETRIC_LOCK_KEY = "qutty.mobile.biometricLock.v1";

export interface MobileShellProps {
  onOpenFullWorkspace(): void;
}

export function MobileShell(props: MobileShellProps) {
  const platform = useMemo(() => detectMobilePlatform(), []);
  const [tab, setTab] = useState<MobileTab>("fleet");
  const [peers, setPeers] = useState<RemoteMachinePeer[]>(() => {
    const raw = loadMachinePeers();
    const { peers: sanitized } = sanitizePeersForStorage(raw);
    return sanitized;
  });
  const [pairName, setPairName] = useState("");
  const [pairEndpoint, setPairEndpoint] = useState("");
  const [pendingPairSecret, setPendingPairSecret] = useState("");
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
  const [locked, setLocked] = useState(() => {
    try {
      return localStorage.getItem(BIOMETRIC_LOCK_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [biometricNotice, setBiometricNotice] = useState("");

  const tabRef = useRef<MobileTab>(tab);
  tabRef.current = tab;
  const biometricLockRef = useRef(biometricLock);
  biometricLockRef.current = biometricLock;

  const handleIncomingDeepLink = (link: QuttyMobileDeepLink) => {
    if (link.kind === "pair" && link.relayUrl) {
      const { sanitized, secret: embeddedSecret } = redactPeerEndpoint(
        link.relayUrl,
      );
      setPairEndpoint(sanitized);
      setPendingPairSecret(link.secret ?? embeddedSecret ?? "");
      setPairName(link.host || "Paired Workstation");
      setTab("fleet");
      setDeepLinkNotice(
        `Ready to pair via ${sanitized}${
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
      return;
    }
    setDeepLinkNotice("Ignored untrusted or invalid deep link.");
  };

  const deepLinkHandlerRef = useRef(handleIncomingDeepLink);
  deepLinkHandlerRef.current = handleIncomingDeepLink;

  // Initialize native mobile bars, OTA, deep links, back button, and app resume locking once.
  useEffect(() => {
    // Migrate any legacy plaintext credentials in localStorage into Denext's native secure store.
    const raw = loadMachinePeers();
    const { peers: sanitized, extractedSecrets } = sanitizePeersForStorage(raw);
    if (extractedSecrets.length > 0) {
      saveMachinePeers(sanitized);
      for (const item of extractedSecrets) {
        void saveMobilePeerSecret(item.peerId, item.secret, {
          requireBiometric: biometricLockRef.current,
        });
      }
    }

    const cleanupShell = initMobileShellRuntime({
      onDeepLinkUrl: (link) => deepLinkHandlerRef.current(link),
      onAndroidBack: () => {
        if (tabRef.current !== "fleet") {
          setTab("fleet");
          return true;
        }
        return false;
      },
    });
    const cleanupLifecycle = onMobileAppStateChange({
      onBackground: () => {
        if (biometricLockRef.current) setLocked(true);
      },
      onResume: () => {
        if (biometricLockRef.current) setLocked(true);
      },
    });
    void inspectMobileOta().then(setOta);
    return () => {
      cleanupShell();
      cleanupLifecycle();
    };
  }, []);

  useEffect(() => {
    setMobilePrivacyScreen(biometricLock);
  }, [biometricLock]);

  const summary = useMemo(() => summarizeFleetPeers(peers), [peers]);
  const leader = useMemo(() => peers.find((p) => p.isLeader) ?? peers[0], [
    peers,
  ]);

  const updatePeers = (next: RemoteMachinePeer[]) => {
    const { peers: sanitized } = sanitizePeersForStorage(next);
    setPeers(sanitized);
    saveMachinePeers(sanitized);
  };

  const addPeer = () => {
    const endpoint = pairEndpoint.trim();
    if (!endpoint) {
      setPairNotice(
        "Enter a qutty-relay wss:// URL, Tailscale host, or paste a qutty://pair link.",
      );
      return;
    }
    if (endpoint.startsWith("qutty://") || endpoint.startsWith("https://")) {
      const parsed = parseQuttyDeepLink(endpoint);
      if (parsed.kind === "unknown") {
        setPairNotice(
          "Only qutty:// links or https://qutty.org universal links with valid relay URLs are accepted.",
        );
        return;
      }
      handleIncomingDeepLink(parsed);
      return;
    }
    if (!isValidMobilePeerEndpoint(endpoint)) {
      setPairNotice(
        "Use a wss:// relay URL, LAN ws:// address, or a valid hostname (e.g. host.ts.net).",
      );
      return;
    }
    const { sanitized: cleanEndpoint, secret: inlineSecret } =
      redactPeerEndpoint(endpoint);
    const peerSecret = pendingPairSecret || inlineSecret;
    const transport = cleanEndpoint.includes(".ts.net")
      ? "tailscale"
      : cleanEndpoint.startsWith("wss://")
      ? "webrtc-rtci"
      : "lan";
    const next = upsertMachinePeer(peers, {
      name: pairName.trim() || "Workstation",
      os: "macos",
      endpoint: cleanEndpoint,
      transport,
      online: true,
      isLeader: peers.length === 0,
      tiles: [],
    });
    const createdPeer = next[next.length - 1];
    updatePeers(next);
    if (peerSecret && createdPeer) {
      void saveMobilePeerSecret(createdPeer.id, peerSecret, {
        requireBiometric: biometricLock,
      });
    }
    setPairName("");
    setPairEndpoint("");
    setPendingPairSecret("");
    setPairNotice(
      peerSecret
        ? "Workstation paired — credentials stored in device secure keychain."
        : "Workstation paired — multiplexed through your Personal Leader Hub.",
    );
    mobileHaptic("success");
  };

  const removePeer = (peerId: string) => {
    updatePeers(removeMachinePeer(peers, peerId));
    void deleteMobilePeerSecret(peerId);
  };

  const unlockApp = async () => {
    setBiometricNotice("");
    const ok = await verifyMobileBiometric("Unlock Qutty Mobile workspace");
    if (!ok) {
      setBiometricNotice(
        platform === "web"
          ? "Biometrics are unavailable in web preview. Open Qutty Mobile on iOS or Android."
          : "Biometric authentication failed or was cancelled.",
      );
      return;
    }
    setLocked(false);
    mobileHaptic("success");
  };

  const openProtectedWorkspace = async (reason: string, peerId?: string) => {
    if (biometricLock) {
      if (peerId && platform !== "web") {
        const secretRes = await loadMobilePeerSecret(peerId, reason);
        if (secretRes.status === "denied") {
          setLocked(true);
          setBiometricNotice(
            "Biometric verification is required to unlock workstation credentials.",
          );
          return;
        }
        if (secretRes.status === "missing") {
          const ok = await verifyMobileBiometric(reason);
          if (!ok) {
            setLocked(true);
            setBiometricNotice(
              "Biometric verification is required to open remote sessions.",
            );
            return;
          }
        }
      } else {
        const ok = await verifyMobileBiometric(reason);
        if (!ok) {
          setLocked(true);
          setBiometricNotice(
            "Biometric verification is required to open remote sessions.",
          );
          return;
        }
      }
      setLocked(false);
    }
    mobileHaptic("light");
    props.onOpenFullWorkspace();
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
    setBiometricNotice("");
    const reason = biometricLock
      ? "Verify your identity to disable Qutty Mobile biometric lock"
      : "Protect paired Qutty workstations and remote keys";
    const ok = await verifyMobileBiometric(reason);
    if (!ok) {
      setBiometricNotice(
        platform === "web"
          ? "Biometric lock requires the native iOS or Android app."
          : "Biometric authentication is required to change this setting.",
      );
      return;
    }
    const next = !biometricLock;
    setBiometricLock(next);
    if (!next) setLocked(false);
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

  if (biometricLock && locked) {
    return (
      <div
        class="qm-shell"
        data-testid="qutty-mobile-shell"
        data-platform={platform}
        data-locked="true"
      >
        <header class="qm-header">
          <div class="qm-brand">
            <span class="qm-brand-dot" aria-hidden="true" />
            <div>
              <h1 class="qm-title">Qutty Mobile</h1>
              <p class="qm-sub">Biometric Lock Active</p>
            </div>
          </div>
        </header>
        <main class="qm-main">
          <section class="qm-section" data-testid="qm-lock-screen">
            <div class="qm-card">
              <div class="qm-card-head">
                <h2>Workspace Locked</h2>
                <span class="qm-pill">Biometric Gate</span>
              </div>
              <p class="qm-hint">
                Verify with Face ID, Touch ID, or Android Biometrics to access
                paired workstations, agent sessions, and remote keys.
              </p>
              <button
                type="button"
                class="qm-btn-primary"
                data-testid="qm-unlock-btn"
                onClick={() => void unlockApp()}
              >
                Unlock with Biometrics
              </button>
              {biometricNotice && (
                <p class="qm-note" role="alert">{biometricNotice}</p>
              )}
            </div>
          </section>
        </main>
      </div>
    );
  }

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
          onClick={() =>
            void openProtectedWorkspace(
              "Verify to open full Qutty workspace",
            )}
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
                        onClick={() =>
                          void openProtectedWorkspace(
                            `Verify to open ${peer.name} tiles`,
                            peer.id,
                          )}
                      >
                        Open Tiles ({peer.tiles.length})
                      </button>
                      <button
                        type="button"
                        class="qm-btn-ghost"
                        onClick={() =>
                          removePeer(peer.id)}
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
                          onClick={() =>
                            void openProtectedWorkspace(
                              `Verify to open ${tile.title} on ${peer.name}`,
                              peer.id,
                            )}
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
                onClick={() =>
                  void openProtectedWorkspace(
                    "Verify to open remote connections",
                  )}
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
                onClick={() =>
                  void openProtectedWorkspace(
                    "Verify to launch AI Companion workspace",
                  )}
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
              {biometricNotice && (
                <p class="qm-note" role="alert">{biometricNotice}</p>
              )}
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
