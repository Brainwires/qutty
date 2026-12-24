// Built-in Windows Remote Desktop (RDP) viewer tile rendered inside TileCluster.
//
// Probes the remote RDP server using pure TypeScript MS-RDPBCGR TPKT / X.224 Connection Request
// negotiation (CredSSP/NLA, TLS, Standard RDP), manages OS Keychain credentials, adjusts
// resolution / virtual channel redirection (clipboard, drives) in-tile, embeds an optional HTML5
// RDP gateway (Guacamole / IronRDP web proxy), and launches native cross-platform RDP engines
// (Windows App, FreeRDP, mstsc.exe, Remmina) directly from the tile.

import { useCallback, useEffect, useMemo, useState } from "denext";
import { TileToolbarPortal } from "./tile-toolbar.tsx";
import type { RemoteBackend } from "../lib/remote/demo.ts";
import { normalizeRdpWebUrl, type RdpTile } from "../lib/remote/store.ts";
import { generateRdpFile } from "../lib/remote/rdp.ts";
import {
  buildRdpClientCoreData,
  type RdpProbeResult,
} from "../lib/remote/rdp-protocol.ts";

export interface RdpTileHooks {
  remote: RemoteBackend;
}

const PRESETS = [
  { label: "1280×720 (HD)", w: 1280, h: 720 },
  { label: "1920×1080 (FHD)", w: 1920, h: 1080 },
  { label: "2560×1440 (QHD)", w: 2560, h: 1440 },
] as const;

export function RdpBody(props: {
  tile: RdpTile;
  focused: boolean;
  hooks: RdpTileHooks;
  toolbarHost?: HTMLElement | null;
  toolbarActive?: boolean;
}) {
  const [probe, setProbe] = useState<RdpProbeResult | null>(null);
  const [probing, setProbing] = useState(true);
  const [width, setWidth] = useState(props.tile.width);
  const [height, setHeight] = useState(props.tile.height);
  const [clipboard, setClipboard] = useState(props.tile.clipboard === true);
  const safeWebUrl = useMemo(
    () => normalizeRdpWebUrl(props.tile.webUrl),
    [props.tile.webUrl],
  );
  const [driveRedirect, setDriveRedirect] = useState(props.tile.driveRedirect);
  const [fullscreen, setFullscreen] = useState(props.tile.fullscreen);
  const [ignoreCert, setIgnoreCert] = useState(props.tile.ignoreCert);
  const [pwDraft, setPwDraft] = useState("");
  const [pwSavedNotice, setPwSavedNotice] = useState<string | null>(null);
  const [launchNotice, setLaunchNotice] = useState<string | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);

  const effectiveTile = useMemo<RdpTile>(() => ({
    ...props.tile,
    width,
    height,
    clipboard,
    driveRedirect,
    fullscreen,
    ignoreCert,
  }), [
    props.tile,
    width,
    height,
    clipboard,
    driveRedirect,
    fullscreen,
    ignoreCert,
  ]);

  const coreCaps = useMemo(
    () =>
      buildRdpClientCoreData({
        width,
        height,
        selectedProtocol: probe?.negotiation?.selectedProtocol,
        clipboard,
        driveRedirect,
      }),
    [
      width,
      height,
      probe?.negotiation?.selectedProtocol,
      clipboard,
      driveRedirect,
    ],
  );

  const runProbe = useCallback(async () => {
    setProbing(true);
    setLaunchError(null);
    try {
      const res = await props.hooks.remote.remoteRdpProbe({
        host: props.tile.host,
        port: props.tile.port,
        ...(props.tile.username ? { username: props.tile.username } : {}),
        ...(props.tile.connectionId
          ? { connectionId: props.tile.connectionId }
          : {}),
      });
      setProbe(res);
    } catch (e) {
      setProbe({
        reachable: false,
        rttMs: 0,
        hasSavedPassword: false,
        detectedClients: [],
        error: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setProbing(false);
    }
  }, [
    props.hooks.remote,
    props.tile.host,
    props.tile.port,
    props.tile.username,
    props.tile.connectionId,
  ]);

  useEffect(() => {
    void runProbe();
  }, [runProbe]);

  const launchNative = async () => {
    setLaunching(true);
    setLaunchError(null);
    setLaunchNotice(null);
    try {
      const res = await props.hooks.remote.remoteRdpLaunchTile(effectiveTile);
      setLaunchNotice(
        `Session active via ${res.launcher} (${width}×${height})`,
      );
    } catch (e) {
      setLaunchError(e instanceof Error ? e.message : String(e));
    } finally {
      setLaunching(false);
    }
  };

  const downloadRdp = () => {
    const blob = new Blob(
      [
        generateRdpFile({
          id: props.tile.connectionId ?? "rdp-tile",
          ...effectiveTile,
        }),
      ],
      { type: "application/x-rdp" },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${props.tile.name.replace(/[^A-Za-z0-9._-]+/g, "_")}.rdp`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const saveKeychainPassword = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (!props.tile.connectionId || !pwDraft) return;
    setLaunchError(null);
    try {
      await props.hooks.remote.remoteRdpSavePassword(
        props.tile.connectionId,
        pwDraft,
      );
      setPwDraft("");
      setPwSavedNotice("Saved to OS Keychain");
      void runProbe();
    } catch (err) {
      setLaunchError(err instanceof Error ? err.message : String(err));
    }
  };

  const phaseClass = probing
    ? "connecting"
    : probe?.reachable && probe.negotiation?.ok
    ? "connected"
    : "disconnected";

  const statusLabel = probing
    ? `Probing ${props.tile.host}:${props.tile.port}…`
    : probe?.reachable && probe.negotiation?.ok
    ? `${props.tile.host}:${props.tile.port} · ${probe.rttMs} ms`
    : probe?.reachable
    ? `${props.tile.host}:${props.tile.port} (negotiation warning)`
    : `Unreachable (${props.tile.host}:${props.tile.port})`;

  const presetVal = PRESETS.some((p) => p.w === width && p.h === height)
    ? `${width}x${height}`
    : "custom";

  return (
    <div class="rmd-tile-body" data-testid="rdp-tile-body">
      <TileToolbarPortal
        host={props.toolbarHost}
        active={props.toolbarActive}
      >
        <div class="rmd-tile-toolbar">
          <span class={`rmd-status-dot rmd-phase-${phaseClass}`} />
          <span class="rmd-status-text" data-testid="rdp-status-text">
            {statusLabel}
          </span>
          {probe?.negotiation && (
            <span
              class="remote-pill"
              data-testid="rdp-proto-pill"
              title="Negotiated MS-RDPBCGR security protocol"
            >
              {probe.negotiation.protocolName}
            </span>
          )}
          {probe?.hasSavedPassword && (
            <span class="remote-pill" title="Credentials stored in OS Keychain">
              keychain
            </span>
          )}
          <span class="rmd-toolbar-spacer" />
          <select
            class="rmd-toolbar-btn"
            aria-label="RDP resolution"
            value={presetVal}
            onChange={(e) => {
              const v = (e.currentTarget as HTMLSelectElement).value;
              const found = PRESETS.find((p) => `${p.w}x${p.h}` === v);
              if (found) {
                setWidth(found.w);
                setHeight(found.h);
              }
            }}
          >
            {PRESETS.map((p) => (
              <option key={p.label} value={`${p.w}x${p.h}`}>
                {p.label}
              </option>
            ))}
            {presetVal === "custom" && (
              <option value="custom">{width}×{height}</option>
            )}
          </select>
          <button
            type="button"
            class={`rmd-toolbar-btn${clipboard ? " is-active" : ""}`}
            title="Toggle cliprdr clipboard redirection"
            onClick={() => setClipboard((c) => !c)}
          >
            Clip
          </button>
          <button
            type="button"
            class={`rmd-toolbar-btn${driveRedirect ? " is-active" : ""}`}
            title="Toggle rdpdr local drive sharing"
            onClick={() => setDriveRedirect((d) => !d)}
          >
            Drives
          </button>
          <button
            type="button"
            class="rmd-toolbar-btn"
            disabled={probing}
            onClick={() => void runProbe()}
          >
            Re-probe
          </button>
          <button
            type="button"
            class="rmd-toolbar-btn"
            onClick={downloadRdp}
          >
            .rdp
          </button>
          <button
            type="button"
            class="rmd-toolbar-btn is-active"
            data-testid="rdp-tile-launch"
            disabled={launching}
            onClick={() => void launchNative()}
          >
            {launching ? "Launching…" : "Launch Session"}
          </button>
        </div>
      </TileToolbarPortal>

      <div class="rmd-viewport rdp-viewport">
        {safeWebUrl
          ? (
            <iframe
              class="rdp-web-frame"
              src={safeWebUrl}
              title={`RDP ${props.tile.name}`}
              sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock allow-downloads"
              referrerPolicy="no-referrer"
              allow={clipboard
                ? "clipboard-read; clipboard-write; fullscreen"
                : "fullscreen"}
            />
          )
          : (
            <div class="rdp-session-console" data-testid="rdp-session-console">
              <div class="rdp-console-card">
                <div class="rdp-console-header">
                  <strong>{props.tile.name}</strong>
                  <span class="field-hint">
                    <code>
                      {props.tile.domain ? `${props.tile.domain}\\` : ""}
                      {props.tile.username ? `${props.tile.username}@` : ""}
                      {props.tile.host}:{props.tile.port}
                    </code>
                  </span>
                </div>

                <div class="rdp-kv-grid">
                  <div class="rdp-kv">
                    <span class="field-label">X.224 / TPKT Handshake</span>
                    <span>
                      {probing
                        ? "Negotiating…"
                        : probe?.reachable && probe.negotiation?.ok
                        ? `Verified (${probe.negotiation.protocolName}, ${probe.rttMs} ms)`
                        : probe?.error ?? "Not connected"}
                    </span>
                  </div>
                  <div class="rdp-kv">
                    <span class="field-label">Display &amp; Color</span>
                    <span>
                      {fullscreen ? "Fullscreen" : `${width}×${height}`}{" "}
                      · 32bpp TrueColor
                    </span>
                  </div>
                  <div class="rdp-kv">
                    <span class="field-label">Virtual Channels</span>
                    <code>{coreCaps.channels.join(", ")}</code>
                  </div>
                  <div class="rdp-kv">
                    <span class="field-label">Detected Native Engines</span>
                    <span>
                      {probe?.detectedClients.length
                        ? probe.detectedClients.join(", ")
                        : "Windows App / FreeRDP / mstsc.exe"}
                    </span>
                  </div>
                </div>

                <div class="rmd-inline-group">
                  <label class="remote-check">
                    <input
                      type="checkbox"
                      checked={fullscreen}
                      onChange={(e) =>
                        setFullscreen(
                          (e.currentTarget as HTMLInputElement).checked,
                        )}
                    />
                    Fullscreen
                  </label>
                  <label class="remote-check">
                    <input
                      type="checkbox"
                      checked={ignoreCert}
                      onChange={(e) =>
                        setIgnoreCert(
                          (e.currentTarget as HTMLInputElement).checked,
                        )}
                    />
                    Ignore TLS certificate warning
                  </label>
                </div>

                {props.tile.connectionId && (
                  <form
                    class="rmd-inline-group"
                    onSubmit={(e) => void saveKeychainPassword(e)}
                  >
                    <input
                      type="password"
                      class="field-input"
                      placeholder={probe?.hasSavedPassword
                        ? "Update OS Keychain password…"
                        : "Save password in OS Keychain…"}
                      value={pwDraft}
                      onInput={(e) =>
                        setPwDraft((e.currentTarget as HTMLInputElement).value)}
                    />
                    <button
                      type="submit"
                      class="btn-quiet"
                      disabled={!pwDraft}
                    >
                      Save Keychain
                    </button>
                  </form>
                )}

                {pwSavedNotice && <div class="field-hint">{pwSavedNotice}</div>}
                {launchNotice && (
                  <div class="field-hint" data-testid="rdp-launch-notice">
                    {launchNotice}
                  </div>
                )}
                {launchError && (
                  <div class="rmd-error" role="alert">
                    {launchError}
                  </div>
                )}

                <div class="rmd-inline-group">
                  <button
                    type="button"
                    class="btn-primary"
                    disabled={launching}
                    onClick={() => void launchNative()}
                  >
                    {launching ? "Launching…" : "Connect in Native RDP Engine"}
                  </button>
                  <button
                    type="button"
                    class="btn-quiet"
                    onClick={() => void runProbe()}
                    disabled={probing}
                  >
                    Re-probe TPKT/X.224
                  </button>
                  <button
                    type="button"
                    class="btn-quiet"
                    onClick={downloadRdp}
                  >
                    Export .rdp
                  </button>
                </div>
              </div>
            </div>
          )}
      </div>
    </div>
  );
}
