"use client";

// Touch-first Qutty Mobile remote workspace shell for iOS, Android & Mobile PWA.
//
// Phase 2 E2EE features:
// - Automatic LAN-first -> E2EE Relay failover + WebRTC P2P DataChannel upgrade with
//   clear transport badge (`LAN Direct` / `WebRTC P2P (E2EE)` / `Relay Tunnel (E2EE)`).
// - Live Coding Tile / Diff / Pending Permission Approval streaming view with 1-tap Approve/Deny.
// - Enforced Biometric Lock / Session Unlock Gate (native Face ID/Touch ID/Android Biometrics,
//   WebAuthn platform authenticator, or salted PBKDF2 local PIN fallback) with visibility-hidden
//   auto-lock timeout blocking all remote actions while locked (Audit H10).
// - Mobile Push Alert Bridge (Web Push / Service Worker notifications + ntfy / Capacitor hook)
//   for `blocked` and `done` agent transitions with per-device preferences.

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
  type RemotePeerTileSummary,
  type RemoteTileActionKind,
  type RemoteTileSnapshot,
  removeMachinePeer,
  saveMachinePeers,
  summarizeFleetPeers,
  upsertMachinePeer,
} from "../lib/remote/hub-sync.ts";
import {
  formatTransportBadge,
  type RemoteTransportKind,
  type RpcEventPayload,
} from "../lib/remote/webrtc-signaling.ts";
import { RemoteFailoverClient } from "../lib/remote/transport-client.ts";
import {
  BiometricLockController,
  type BiometricLockSnapshot,
  type StoredPinCredential,
} from "../lib/remote/biometric-lock.ts";
import { showLocalWebNotification } from "../lib/remote/push-alerts.ts";
import { QUTTY_MOBILE_OTA_FEED_URL } from "../lib/updates/config.ts";

type MobileTab = "fleet" | "inbox" | "remote" | "companion" | "settings";

const DEFAULT_OTA_BASE_URL = QUTTY_MOBILE_OTA_FEED_URL;
const OTA_URL_KEY = "qutty.mobile.otaUrl.v1";
const BIOMETRIC_LOCK_KEY = "qutty.mobile.biometricLock.v1";
const BIOMETRIC_TIMEOUT_KEY = "qutty.mobile.biometricTimeoutMs.v1";
const BIOMETRIC_PIN_KEY = "qutty.mobile.biometricPinHash.v1";
const PUSH_PREFS_KEY = "qutty.mobile.pushPrefs.v1";

interface MobilePushPrefs {
  enabled: boolean;
  notifyOnBlocked: boolean;
  notifyOnDone: boolean;
  ntfyUrl: string;
}

const DEFAULT_PUSH_PREFS: MobilePushPrefs = {
  enabled: true,
  notifyOnBlocked: true,
  notifyOnDone: true,
  ntfyUrl: "",
};

function loadStoredPin(): StoredPinCredential | null {
  try {
    const raw = localStorage.getItem(BIOMETRIC_PIN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredPinCredential>;
    if (
      typeof parsed.saltB64 === "string" &&
      typeof parsed.hashB64 === "string" &&
      typeof parsed.iterations === "number"
    ) {
      return {
        saltB64: parsed.saltB64,
        hashB64: parsed.hashB64,
        iterations: parsed.iterations,
      };
    }
  } catch { /* ignore */ }
  return null;
}

function loadStoredTimeoutMs(): number {
  try {
    const raw = localStorage.getItem(BIOMETRIC_TIMEOUT_KEY);
    if (raw !== null) {
      const n = Number(raw);
      if (Number.isFinite(n) && n >= 0) return n;
    }
  } catch { /* ignore */ }
  return 30_000;
}

function loadStoredPushPrefs(): MobilePushPrefs {
  try {
    const raw = localStorage.getItem(PUSH_PREFS_KEY);
    if (!raw) return DEFAULT_PUSH_PREFS;
    const p = JSON.parse(raw) as Partial<MobilePushPrefs>;
    return {
      enabled: p.enabled !== false,
      notifyOnBlocked: p.notifyOnBlocked !== false,
      notifyOnDone: p.notifyOnDone !== false,
      ntfyUrl: typeof p.ntfyUrl === "string" ? p.ntfyUrl : "",
    };
  } catch {
    return DEFAULT_PUSH_PREFS;
  }
}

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
  const [pendingPairRoom, setPendingPairRoom] = useState("");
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

  // Biometric Lock / Session Unlock Gate controller (Audit H10).
  const lockController = useMemo(() => {
    let initialEnabled = false;
    try {
      initialEnabled = localStorage.getItem(BIOMETRIC_LOCK_KEY) === "1";
    } catch { /* ignore */ }
    return new BiometricLockController({
      enabled: initialEnabled,
      locked: initialEnabled,
      lockTimeoutMs: loadStoredTimeoutMs(),
      pinCredential: loadStoredPin(),
      deps: {
        verifyNativeBiometric: platform !== "web"
          ? (reason) => verifyMobileBiometric(reason)
          : undefined,
      },
    });
  }, [platform]);

  const [lockState, setLockState] = useState<BiometricLockSnapshot>(() =>
    lockController.snapshot()
  );
  const [biometricNotice, setBiometricNotice] = useState("");
  const [pinInput, setPinInput] = useState("");
  const [newPinInput, setNewPinInput] = useState("");

  // Live remote transport & Coding tile streaming state.
  const [transport, setTransport] = useState<RemoteTransportKind>(
    "disconnected",
  );
  const [connectedPeerId, setConnectedPeerId] = useState<string | null>(null);
  const [liveTiles, setLiveTiles] = useState<RemotePeerTileSummary[]>([]);
  const [selectedTileId, setSelectedTileId] = useState<string | null>(null);
  const [tileSnapshot, setTileSnapshot] = useState<RemoteTileSnapshot | null>(
    null,
  );
  const [replyText, setReplyText] = useState("");
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [remoteNotice, setRemoteNotice] = useState("");

  // Mobile Push Alert preferences.
  const [pushPrefs, setPushPrefs] = useState<MobilePushPrefs>(() =>
    loadStoredPushPrefs()
  );
  const [pushNotice, setPushNotice] = useState("");

  const clientRef = useRef<RemoteFailoverClient | null>(null);
  const tabRef = useRef<MobileTab>(tab);
  tabRef.current = tab;
  const pushPrefsRef = useRef<MobilePushPrefs>(pushPrefs);
  pushPrefsRef.current = pushPrefs;
  const selectedTileIdRef = useRef<string | null>(selectedTileId);
  selectedTileIdRef.current = selectedTileId;

  useEffect(() => {
    return lockController.subscribe(setLockState);
  }, [lockController]);

  const handleIncomingRemoteEvent = (ev: RpcEventPayload) => {
    if (ev.event === "tiles_list" && ev.tiles) {
      setLiveTiles(ev.tiles);
      return;
    }
    if (
      (ev.event === "tile_snapshot" || ev.event === "permission_pending") &&
      ev.snapshot
    ) {
      const snap = ev.snapshot;
      setLiveTiles((prev) => {
        const idx = prev.findIndex((t) => t.id === snap.id);
        const summary: RemotePeerTileSummary = {
          id: snap.id,
          title: snap.title,
          kind: snap.kind,
          status: snap.status,
          ...(snap.harness ? { harness: snap.harness } : {}),
          ...(snap.cwd ? { cwd: snap.cwd } : {}),
          ...(snap.url ? { url: snap.url } : {}),
          ...(snap.pendingApprovals?.[0]
            ? { pendingApproval: snap.pendingApprovals[0] }
            : {}),
          ...(snap.lines ? { lastLines: snap.lines.slice(-4) } : {}),
        };
        if (idx === -1) return [...prev, summary];
        const next = [...prev];
        next[idx] = summary;
        return next;
      });
      if (
        !selectedTileIdRef.current || selectedTileIdRef.current === snap.id
      ) {
        setTileSnapshot(snap);
      }
      if (
        ev.event === "permission_pending" && pushPrefsRef.current.enabled &&
        pushPrefsRef.current.notifyOnBlocked
      ) {
        const perm = snap.pendingApprovals?.[0];
        void showLocalWebNotification({
          tileId: snap.id,
          transition: "blocked",
          title: `${snap.title} needs approval`,
          body: perm ? `${perm.toolName}: ${perm.summary}` : "Action required",
        });
      }
      return;
    }
    if (ev.event === "tile_closed" && ev.tileId) {
      setLiveTiles((prev) => prev.filter((t) => t.id !== ev.tileId));
      if (selectedTileIdRef.current === ev.tileId) {
        setSelectedTileId(null);
        setTileSnapshot(null);
      }
      return;
    }
    if (ev.event === "agent_status" && ev.tileId && ev.transition) {
      const prefs = pushPrefsRef.current;
      const shouldNotify = prefs.enabled &&
        ((ev.transition === "blocked" && prefs.notifyOnBlocked) ||
          (ev.transition === "done" && prefs.notifyOnDone));
      if (shouldNotify) {
        void showLocalWebNotification({
          tileId: ev.tileId,
          transition: ev.transition === "blocked" ? "blocked" : "done",
          title: ev.title ?? `Agent ${ev.transition}`,
          body: ev.body ?? `Tile ${ev.tileId} is ${ev.transition}`,
        });
        setDeepLinkNotice(
          `${ev.title ?? "Agent"}: ${ev.body ?? ev.transition}`,
        );
      }
    }
  };

  const remoteEventHandlerRef = useRef(handleIncomingRemoteEvent);
  remoteEventHandlerRef.current = handleIncomingRemoteEvent;

  const handleIncomingDeepLink = (link: QuttyMobileDeepLink) => {
    if (link.kind === "pair" && link.relayUrl) {
      const { sanitized, secret: embeddedSecret } = redactPeerEndpoint(
        link.relayUrl,
      );
      setPairEndpoint(sanitized);
      setPendingPairSecret(link.secret ?? embeddedSecret ?? "");
      setPendingPairRoom(link.roomId ?? "");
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
      if (link.tileId) setSelectedTileId(link.tileId);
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

  // Initialize native mobile bars, OTA, deep links, back button, and visibility auto-lock once.
  useEffect(() => {
    const raw = loadMachinePeers();
    const { peers: sanitized, extractedSecrets } = sanitizePeersForStorage(raw);
    if (extractedSecrets.length > 0) {
      saveMachinePeers(sanitized);
      for (const item of extractedSecrets) {
        void saveMobilePeerSecret(item.peerId, item.secret, {
          requireBiometric: lockController.snapshot().enabled,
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
        lockController.onVisibilityChange(true);
      },
      onResume: (awayMs) => {
        const snap = lockController.snapshot();
        if (snap.enabled && awayMs >= snap.lockTimeoutMs) {
          lockController.lock("Locked after background timeout");
        } else {
          lockController.onVisibilityChange(false);
        }
      },
    });

    const onDocVis = () => {
      if (typeof document === "undefined") return;
      lockController.onVisibilityChange(document.visibilityState === "hidden");
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onDocVis);
    }

    const timeoutPoll = setInterval(() => {
      lockController.checkBackgroundTimeout();
    }, 5_000);

    void inspectMobileOta().then(setOta);
    return () => {
      clearInterval(timeoutPoll);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onDocVis);
      }
      cleanupShell();
      cleanupLifecycle();
      clientRef.current?.close();
      clientRef.current = null;
    };
  }, [lockController]);

  useEffect(() => {
    setMobilePrivacyScreen(lockState.enabled);
  }, [lockState.enabled]);

  /** Guard: strictly block ALL remote actions while Biometric Lock is active & locked. */
  const requireUnlockedAction = (): boolean => {
    if (!lockController.canPerformRemoteAction()) {
      setBiometricNotice(
        "Workspace is locked. Unlock with Biometrics or PIN to perform remote actions.",
      );
      return false;
    }
    return true;
  };

  const summary = useMemo(() => {
    const mergedPeers = peers.map((p) =>
      p.id === connectedPeerId && liveTiles.length > 0
        ? { ...p, tiles: liveTiles }
        : p
    );
    return summarizeFleetPeers(mergedPeers);
  }, [peers, connectedPeerId, liveTiles]);

  const leader = useMemo(() => peers.find((p) => p.isLeader) ?? peers[0], [
    peers,
  ]);

  const updatePeers = (next: RemoteMachinePeer[]) => {
    const { peers: sanitized } = sanitizePeersForStorage(next);
    setPeers(sanitized);
    saveMachinePeers(sanitized);
  };

  const connectToPeer = async (peer: RemoteMachinePeer) => {
    if (!requireUnlockedAction()) return;
    setRemoteBusy(true);
    setRemoteNotice("");
    try {
      clientRef.current?.close();
      clientRef.current = null;
      let secret = peer.relaySecret ?? "";
      let bearerToken = "";
      if (platform !== "web") {
        const stored = await loadMobilePeerSecret(
          peer.id,
          `Unlock credentials for ${peer.name}`,
        );
        if (stored.status === "denied") {
          lockController.lock("Credential biometric check denied");
          return;
        }
        if (stored.status === "ok") {
          try {
            const parsed = JSON.parse(stored.value) as Record<string, string>;
            secret = parsed.secret || secret;
            bearerToken = parsed.token || parsed.bearerToken || "";
          } catch {
            secret = stored.value;
          }
        }
      }
      try {
        bearerToken = bearerToken ||
          localStorage.getItem("qutty.remote.session") || "";
      } catch { /* ignore */ }

      const isRelayEndpoint = peer.endpoint.startsWith("wss://") ||
        peer.endpoint.startsWith("ws://");
      const peerUrl = isRelayEndpoint ? undefined : peer.endpoint;
      const relayUrl = peer.relayUrl ||
        (isRelayEndpoint ? peer.endpoint : undefined);

      const client = new RemoteFailoverClient({
        peerUrl,
        bearerToken,
        allowLanHttp: true,
        preferWebRtc: true,
        autoReconnect: true,
        ...(relayUrl && peer.relayRoomId && secret
          ? {
            relay: {
              relayUrl,
              roomId: peer.relayRoomId,
              relaySecret: secret,
            },
          }
          : {}),
        onTransportChange: (t) => setTransport(t),
        onEvent: (ev) => remoteEventHandlerRef.current(ev),
      });
      clientRef.current = client;
      setConnectedPeerId(peer.id);

      const activeTransport = await client.connect();
      setTransport(activeTransport);
      if (activeTransport === "disconnected") {
        setRemoteNotice(
          `Could not reach ${peer.name} over LAN or E2EE relay.`,
        );
        return;
      }

      const tilesRes = await client.request({
        method: "GET",
        path: "/api/hub/tiles",
      });
      if (tilesRes.ok && Array.isArray(tilesRes.body.tiles)) {
        const fetched = tilesRes.body.tiles as RemotePeerTileSummary[];
        setLiveTiles(fetched);
        if (fetched.length > 0 && !selectedTileId) {
          setSelectedTileId(fetched[0].id);
        }
      }
      if (activeTransport !== "lan") {
        await client.subscribeEvents();
      }
      setRemoteNotice(
        `Connected to ${peer.name} via ${
          formatTransportBadge(activeTransport)
        }.`,
      );
      mobileHaptic("success");
    } finally {
      setRemoteBusy(false);
    }
  };

  const inspectTile = async (tileId: string) => {
    if (!requireUnlockedAction()) return;
    setSelectedTileId(tileId);
    const client = clientRef.current;
    if (!client) return;
    setRemoteBusy(true);
    try {
      const res = await client.request({
        method: "GET",
        path: `/api/hub/tiles/${encodeURIComponent(tileId)}/snapshot`,
      });
      if (res.ok && res.body.snapshot) {
        setTileSnapshot(res.body.snapshot as RemoteTileSnapshot);
      }
      if (client.transport !== "lan") {
        await client.subscribeEvents(tileId);
      }
    } finally {
      setRemoteBusy(false);
    }
  };

  const runRemoteTileAction = async (
    tileId: string,
    action: RemoteTileActionKind,
    extra?: { requestId?: string; always?: boolean; text?: string },
  ) => {
    if (!requireUnlockedAction()) return;
    const client = clientRef.current;
    if (!client) {
      setRemoteNotice("Connect to a workstation first.");
      return;
    }
    setRemoteBusy(true);
    setRemoteNotice("");
    try {
      const res = await client.request({
        method: "POST",
        path: "/api/hub/tiles/action",
        body: { tileId, action, ...extra },
      });
      if (res.ok && res.body.ok === true) {
        mobileHaptic("success");
        setRemoteNotice(
          `Executed ${action} via ${formatTransportBadge(res.transport)}.`,
        );
        await inspectTile(tileId);
      } else {
        setRemoteNotice(
          res.ok
            ? String(res.body.error ?? `Action '${action}' failed.`)
            : res.error,
        );
      }
    } finally {
      setRemoteBusy(false);
    }
  };

  const sendRemotePrompt = async (tileId: string) => {
    if (!requireUnlockedAction()) return;
    const text = replyText.trim();
    if (!text) return;
    const client = clientRef.current;
    if (!client) {
      setRemoteNotice("Connect to a workstation first.");
      return;
    }
    setRemoteBusy(true);
    setRemoteNotice("");
    try {
      const res = await client.request({
        method: "POST",
        path: "/api/hub/tiles/prompt",
        body: { tileId, text },
      });
      if (res.ok && res.body.ok === true) {
        setReplyText("");
        mobileHaptic("light");
        setRemoteNotice("Sent reply to agent ✓");
        await inspectTile(tileId);
      } else {
        setRemoteNotice(
          res.ok
            ? String(res.body.error ?? "Failed to send prompt.")
            : res.error,
        );
      }
    } finally {
      setRemoteBusy(false);
    }
  };

  const addPeer = () => {
    if (!requireUnlockedAction()) return;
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
    const transportKind = cleanEndpoint.includes(".ts.net")
      ? "tailscale"
      : cleanEndpoint.startsWith("wss://")
      ? "webrtc-rtci"
      : "lan";
    const next = upsertMachinePeer(peers, {
      name: pairName.trim() || "Workstation",
      os: "macos",
      endpoint: cleanEndpoint,
      transport: transportKind,
      online: true,
      isLeader: peers.length === 0,
      tiles: [],
      ...(pendingPairRoom ? { relayRoomId: pendingPairRoom } : {}),
    });
    const createdPeer = next[next.length - 1];
    updatePeers(next);
    if (peerSecret && createdPeer) {
      void saveMobilePeerSecret(createdPeer.id, peerSecret, {
        requireBiometric: lockState.enabled,
      });
    }
    setPairName("");
    setPairEndpoint("");
    setPendingPairSecret("");
    setPendingPairRoom("");
    setPairNotice(
      peerSecret
        ? "Workstation paired — credentials stored in device secure keychain."
        : "Workstation paired — multiplexed through your Personal Leader Hub.",
    );
    mobileHaptic("success");
  };

  const removePeer = (peerId: string) => {
    if (!requireUnlockedAction()) return;
    if (connectedPeerId === peerId) {
      clientRef.current?.close();
      clientRef.current = null;
      setConnectedPeerId(null);
      setLiveTiles([]);
      setTileSnapshot(null);
      setTransport("disconnected");
    }
    updatePeers(removeMachinePeer(peers, peerId));
    void deleteMobilePeerSecret(peerId);
  };

  const unlockApp = async (withPin?: string) => {
    setBiometricNotice("");
    const res = await lockController.unlock({
      reason: "Unlock Qutty Mobile workspace",
      ...(withPin !== undefined ? { pin: withPin } : {}),
    });
    if (!res.ok) {
      setBiometricNotice(
        res.error ?? "Biometric authentication failed or was cancelled.",
      );
      return;
    }
    setPinInput("");
    mobileHaptic("success");
  };

  const openProtectedWorkspace = async (reason: string, peerId?: string) => {
    if (!requireUnlockedAction()) return;
    if (lockState.enabled) {
      if (peerId && platform !== "web") {
        const secretRes = await loadMobilePeerSecret(peerId, reason);
        if (secretRes.status === "denied") {
          lockController.lock("Biometric verification required");
          setBiometricNotice(
            "Biometric verification is required to unlock workstation credentials.",
          );
          return;
        }
        if (secretRes.status === "missing") {
          const res = await lockController.unlock({ reason });
          if (!res.ok) {
            lockController.lock("Biometric verification required");
            setBiometricNotice(
              res.error ??
                "Biometric verification is required to open remote sessions.",
            );
            return;
          }
        }
      } else if (!lockController.canPerformRemoteAction()) {
        const res = await lockController.unlock({ reason });
        if (!res.ok) {
          lockController.lock("Biometric verification required");
          setBiometricNotice(
            res.error ??
              "Biometric verification is required to open remote sessions.",
          );
          return;
        }
      }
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
    const pin = newPinInput.trim() || pinInput.trim() || undefined;
    if (lockState.enabled) {
      const res = await lockController.disable({
        reason: "Verify your identity to disable Qutty Mobile biometric lock",
        ...(pin ? { pin } : {}),
      });
      if (!res.ok) {
        setBiometricNotice(
          res.error ?? "Biometric authentication is required to disable lock.",
        );
        return;
      }
      try {
        localStorage.setItem(BIOMETRIC_LOCK_KEY, "0");
      } catch { /* ignore */ }
      mobileHaptic("light");
      return;
    }

    const res = await lockController.enable({
      reason: "Protect paired Qutty workstations and remote keys",
      ...(pin ? { pin } : {}),
    });
    if (!res.ok) {
      setBiometricNotice(
        res.error ??
          "Biometric or PIN verification is required to enable Biometric Lock.",
      );
      return;
    }
    try {
      localStorage.setItem(BIOMETRIC_LOCK_KEY, "1");
    } catch { /* ignore */ }
    setNewPinInput("");
    setPinInput("");
    mobileHaptic("success");
  };

  const savePinFallback = async () => {
    setBiometricNotice("");
    try {
      const cred = await lockController.configureFallbackPin(newPinInput);
      try {
        localStorage.setItem(BIOMETRIC_PIN_KEY, JSON.stringify(cred));
      } catch { /* ignore */ }
      setNewPinInput("");
      setBiometricNotice(
        "Salted local PIN fallback saved (used when WebAuthn / OS biometrics are unavailable).",
      );
      mobileHaptic("success");
    } catch (e) {
      setBiometricNotice(e instanceof Error ? e.message : String(e));
    }
  };

  const updateLockTimeout = (ms: number) => {
    lockController.setLockTimeoutMs(ms);
    try {
      localStorage.setItem(BIOMETRIC_TIMEOUT_KEY, String(ms));
    } catch { /* ignore */ }
  };

  const updatePushPrefs = (next: MobilePushPrefs) => {
    setPushPrefs(next);
    try {
      localStorage.setItem(PUSH_PREFS_KEY, JSON.stringify(next));
    } catch { /* ignore */ }
  };

  const syncPushPreferences = async () => {
    if (!requireUnlockedAction()) return;
    setPushNotice("");
    const Notif = (globalThis as unknown as {
      Notification?: {
        permission: string;
        requestPermission?: () => Promise<string>;
      };
    }).Notification;
    if (
      pushPrefs.enabled && Notif && Notif.permission === "default" &&
      typeof Notif.requestPermission === "function"
    ) {
      try {
        await Notif.requestPermission();
      } catch { /* ignore */ }
    }
    const client = clientRef.current;
    if (!client) {
      setPushNotice(
        "Saved locally — connect to a workstation to sync push alerts.",
      );
      return;
    }
    const res = await client.request({
      method: "POST",
      path: "/api/remote/push/subscribe",
      body: {
        enabled: pushPrefs.enabled,
        notifyOnBlocked: pushPrefs.notifyOnBlocked,
        notifyOnDone: pushPrefs.notifyOnDone,
        ...(pushPrefs.ntfyUrl.trim()
          ? { ntfyUrl: pushPrefs.ntfyUrl.trim() }
          : {}),
        platform,
      },
    });
    setPushNotice(
      res.ok && res.body.ok === true
        ? "Push alert preferences synced to workstation ✓"
        : res.ok
        ? String(res.body.error ?? "Could not sync push preferences.")
        : res.error,
    );
  };

  const needsTiles = useMemo(() => {
    const livePeer = peers.find((p) => p.id === connectedPeerId);
    const items: Array<
      { peer: RemoteMachinePeer; tile: RemotePeerTileSummary }
    > = [];
    for (const p of peers) {
      const sourceTiles = p.id === connectedPeerId && liveTiles.length > 0
        ? liveTiles
        : p.tiles;
      for (const t of sourceTiles) {
        if (
          t.status === "needs" || t.status === "working" ||
          t.kind === "coding"
        ) {
          items.push({ peer: p, tile: t });
        }
      }
    }
    if (!livePeer && liveTiles.length > 0) {
      const synthPeer: RemoteMachinePeer = {
        id: "live-host",
        name: "Connected Workstation",
        os: "macos",
        endpoint: "",
        transport: "webrtc-rtci",
        online: true,
        isLeader: true,
        lastSeenAt: Date.now(),
        tiles: liveTiles,
      };
      for (const t of liveTiles) {
        items.push({ peer: synthPeer, tile: t });
      }
    }
    return items;
  }, [peers, connectedPeerId, liveTiles]);

  if (lockState.enabled && lockState.locked) {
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
          <span class="qm-pill" data-testid="qm-transport-badge">
            Locked
          </span>
        </header>
        <main class="qm-main">
          <section class="qm-section" data-testid="qm-lock-screen">
            <div class="qm-card">
              <div class="qm-card-head">
                <h2>Workspace Locked</h2>
                <span class="qm-pill">Biometric Gate</span>
              </div>
              <p class="qm-hint">
                Verify with Face ID, Touch ID, Android Biometrics, or WebAuthn
                platform authenticator to unlock paired workstations, live agent
                approvals, and remote keys.
              </p>
              <button
                type="button"
                class="qm-btn-primary"
                data-testid="qm-unlock-btn"
                onClick={() => void unlockApp()}
              >
                Unlock with Biometrics
              </button>
              {lockState.hasPinFallback && (
                <div class="qm-form">
                  <input
                    type="password"
                    inputMode="numeric"
                    class="qm-input"
                    data-testid="qm-pin-input"
                    placeholder="Or enter local PIN fallback"
                    value={pinInput}
                    onInput={(e) =>
                      setPinInput((e.target as HTMLInputElement).value)}
                  />
                  <button
                    type="button"
                    class="qm-btn-ghost"
                    data-testid="qm-pin-unlock-btn"
                    disabled={!pinInput.trim()}
                    onClick={() => void unlockApp(pinInput)}
                  >
                    Unlock with Local PIN
                  </button>
                </div>
              )}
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
      data-locked="false"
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
        <div class="qm-header-right">
          <span
            class={`qm-pill qm-transport-${transport}`}
            data-testid="qm-transport-badge"
          >
            {formatTransportBadge(transport)}
          </span>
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
        </div>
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
                <span class="qm-pill">E2EE · LAN → Relay</span>
              </div>
              <p class="qm-hint">
                Connects LAN Direct first, automatically failing over to WebRTC
                P2P or your AES-256-GCM <code>qutty-relay</code>{" "}
                tunnel across NATs.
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
                        disabled={remoteBusy}
                        onClick={() =>
                          void connectToPeer(peer)}
                      >
                        {connectedPeerId === peer.id &&
                            transport !== "disconnected"
                          ? `Connected (${formatTransportBadge(transport)})`
                          : "Connect E2EE"}
                      </button>
                      <button
                        type="button"
                        class="qm-btn-ghost"
                        onClick={() =>
                          void openProtectedWorkspace(
                            `Verify to open ${peer.name} tiles`,
                            peer.id,
                          )}
                      >
                        Tiles ({peer.id === connectedPeerId &&
                            liveTiles.length > 0
                          ? liveTiles.length
                          : peer.tiles.length})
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
            {remoteNotice && <p class="qm-note">{remoteNotice}</p>}
          </section>
        )}

        {tab === "inbox" && (
          <section class="qm-section" data-testid="qm-pane-inbox">
            <div class="qm-card">
              <div class="qm-card-head">
                <h2>Needs You &amp; Live Coding Agents</h2>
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
                            {tile.pendingApproval
                              ? ` · Pending: ${tile.pendingApproval.toolName}`
                              : ""}
                          </span>
                        </div>
                        <div class="qm-peer-actions">
                          <button
                            type="button"
                            class="qm-btn-primary"
                            onClick={() =>
                              void inspectTile(tile.id)}
                          >
                            Inspect
                          </button>
                          <button
                            type="button"
                            class="qm-btn-ghost"
                            onClick={() =>
                              void openProtectedWorkspace(
                                `Verify to open ${tile.title} on ${peer.name}`,
                                peer.id,
                              )}
                          >
                            Open
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
            </div>

            {tileSnapshot && (
              <div class="qm-card" data-testid="qm-tile-inspector">
                <div class="qm-card-head">
                  <div>
                    <h2>{tileSnapshot.title}</h2>
                    <span class="qm-meta">
                      {tileSnapshot.kind} · {tileSnapshot.status}
                      {tileSnapshot.harness ? ` · ${tileSnapshot.harness}` : ""}
                      {tileSnapshot.cwd ? ` · ${tileSnapshot.cwd}` : ""}
                    </span>
                  </div>
                  <span class="qm-pill">
                    {formatTransportBadge(transport)}
                  </span>
                </div>

                {tileSnapshot.pendingApprovals &&
                  tileSnapshot.pendingApprovals.length > 0 && (
                  <div
                    class="qm-approval-box"
                    data-testid="qm-pending-approvals"
                  >
                    <strong>Pending Permission Approval</strong>
                    {tileSnapshot.pendingApprovals.map((perm) => (
                      <div key={perm.requestId} class="qm-approval-item">
                        <div class="qm-approval-title">
                          <code>{perm.toolName}</code> — {perm.summary}
                        </div>
                        <div class="qm-peer-actions">
                          <button
                            type="button"
                            class="qm-btn-primary"
                            data-testid="qm-approve-btn"
                            disabled={remoteBusy}
                            onClick={() =>
                              void runRemoteTileAction(
                                tileSnapshot.id,
                                "approve",
                                { requestId: perm.requestId },
                              )}
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            class="qm-btn-ghost"
                            disabled={remoteBusy}
                            onClick={() =>
                              void runRemoteTileAction(
                                tileSnapshot.id,
                                "approve",
                                { requestId: perm.requestId, always: true },
                              )}
                          >
                            Always Allow
                          </button>
                          <button
                            type="button"
                            class="qm-btn-ghost qm-btn-danger"
                            data-testid="qm-deny-btn"
                            disabled={remoteBusy}
                            onClick={() =>
                              void runRemoteTileAction(
                                tileSnapshot.id,
                                "deny",
                                { requestId: perm.requestId },
                              )}
                          >
                            Deny
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {tileSnapshot.diffs && tileSnapshot.diffs.length > 0 && (
                  <div class="qm-diff-box" data-testid="qm-tile-diffs">
                    <strong>Changed Files &amp; Diffs</strong>
                    <pre class="qm-diff-pre">
                      {tileSnapshot.diffs.join("\n")}
                    </pre>
                  </div>
                )}

                {tileSnapshot.messages && tileSnapshot.messages.length > 0 && (
                  <div class="qm-chat-box" data-testid="qm-tile-chat">
                    <strong>Live Transcript</strong>
                    <div class="qm-list">
                      {tileSnapshot.messages.slice(-8).map((m) => (
                        <div key={m.id} class={`qm-chat-msg is-${m.role}`}>
                          <span class="qm-meta">{m.role}</span>
                          <div>{m.text}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div class="qm-form">
                  <input
                    type="text"
                    class="qm-input"
                    data-testid="qm-agent-reply-input"
                    placeholder="Reply to coding agent…"
                    value={replyText}
                    onInput={(e) =>
                      setReplyText((e.target as HTMLInputElement).value)}
                  />
                  <button
                    type="button"
                    class="qm-btn-primary"
                    data-testid="qm-agent-reply-send"
                    disabled={remoteBusy || !replyText.trim()}
                    onClick={() =>
                      void sendRemotePrompt(tileSnapshot.id)}
                  >
                    Send Reply
                  </button>
                </div>
                {remoteNotice && <p class="qm-note">{remoteNotice}</p>}
              </div>
            )}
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

            <div class="qm-card" data-testid="qm-biometric-settings">
              <div class="qm-card-head">
                <h2>Device Security &amp; Biometric Lock</h2>
                <div class="qm-peer-actions">
                  {lockState.enabled && (
                    <button
                      type="button"
                      class="qm-btn-ghost"
                      data-testid="qm-lock-now-btn"
                      onClick={() => lockController.lock("Locked manually")}
                    >
                      Lock Now
                    </button>
                  )}
                  <button
                    type="button"
                    class={lockState.enabled
                      ? "qm-btn-primary"
                      : "qm-btn-ghost"}
                    data-testid="qm-biometric-toggle"
                    onClick={() => void toggleBiometric()}
                  >
                    {lockState.enabled
                      ? "Biometric Lock On"
                      : "Enable Biometric Lock"}
                  </button>
                </div>
              </div>
              <p class="qm-hint">
                Gate all remote approvals, diffs, and workstation credentials
                behind Face ID, Touch ID, Android Biometrics, WebAuthn platform
                authenticator, or a salted local PIN fallback. Auto-locks when
                backgrounded.
              </p>
              <div class="qm-form">
                <label class="qm-meta">
                  Auto-lock timeout on background:
                  <select
                    class="qm-input"
                    value={String(lockState.lockTimeoutMs)}
                    onChange={(e) =>
                      updateLockTimeout(
                        Number((e.target as HTMLSelectElement).value) || 0,
                      )}
                  >
                    <option value="0">Immediately on background</option>
                    <option value="30000">30 seconds</option>
                    <option value="60000">1 minute</option>
                    <option value="300000">5 minutes</option>
                  </select>
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  class="qm-input"
                  data-testid="qm-set-pin-input"
                  placeholder={lockState.hasPinFallback
                    ? "Update local PIN fallback (min 4 digits)"
                    : "Set local PIN fallback (min 4 digits)"}
                  value={newPinInput}
                  onInput={(e) =>
                    setNewPinInput((e.target as HTMLInputElement).value)}
                />
                <button
                  type="button"
                  class="qm-btn-ghost"
                  data-testid="qm-save-pin-btn"
                  disabled={newPinInput.trim().length < 4}
                  onClick={() => void savePinFallback()}
                >
                  {lockState.hasPinFallback
                    ? "Update Local PIN Fallback"
                    : "Save Local PIN Fallback"}
                </button>
              </div>
              {biometricNotice && (
                <p class="qm-note" role="alert">{biometricNotice}</p>
              )}
            </div>

            <div class="qm-card" data-testid="qm-push-settings">
              <div class="qm-card-head">
                <h2>Mobile Push Alerts</h2>
                <span class="qm-pill">
                  {pushPrefs.enabled ? "Active" : "Paused"}
                </span>
              </div>
              <p class="qm-hint">
                Receive push notifications via Web Push / Service Worker,
                ntfy.sh, or Capacitor push when an agent is blocked waiting for
                permission or finishes its turn.
              </p>
              <div class="qm-form">
                <label class="qm-checkbox-row">
                  <input
                    type="checkbox"
                    checked={pushPrefs.enabled}
                    onChange={(e) =>
                      updatePushPrefs({
                        ...pushPrefs,
                        enabled: (e.target as HTMLInputElement).checked,
                      })}
                  />
                  <span>Enable mobile push alerts</span>
                </label>
                <label class="qm-checkbox-row">
                  <input
                    type="checkbox"
                    checked={pushPrefs.notifyOnBlocked}
                    onChange={(e) =>
                      updatePushPrefs({
                        ...pushPrefs,
                        notifyOnBlocked: (e.target as HTMLInputElement).checked,
                      })}
                  />
                  <span>Alert when agent is blocked (permission / input)</span>
                </label>
                <label class="qm-checkbox-row">
                  <input
                    type="checkbox"
                    checked={pushPrefs.notifyOnDone}
                    onChange={(e) =>
                      updatePushPrefs({
                        ...pushPrefs,
                        notifyOnDone: (e.target as HTMLInputElement).checked,
                      })}
                  />
                  <span>Alert when agent finishes turn</span>
                </label>
                <input
                  type="url"
                  class="qm-input"
                  placeholder="Optional ntfy.sh / self-hosted webhook URL"
                  value={pushPrefs.ntfyUrl}
                  onInput={(e) =>
                    updatePushPrefs({
                      ...pushPrefs,
                      ntfyUrl: (e.target as HTMLInputElement).value,
                    })}
                />
                <button
                  type="button"
                  class="qm-btn-primary"
                  data-testid="qm-sync-push-btn"
                  onClick={() => void syncPushPreferences()}
                >
                  Save &amp; Sync Push Preferences
                </button>
                {pushNotice && <p class="qm-note">{pushNotice}</p>}
              </div>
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
