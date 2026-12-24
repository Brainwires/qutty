// Built-in ReachMyDevice v1.9 remote desktop viewer tile (rendered inside TileCluster).
// Supports Opus audio mute/unmute, E2E drag-and-drop file transfer, digital zoom + pan with
// lossless PNG crisp viewport tile overlay, auto clipboard sync, special key combos, Keychain
// host-password save, live FPS/RTT/codec stats HUD, and automatic reconnect.

import { useCallback, useEffect, useMemo, useRef, useState } from "denext";
import { TileToolbarPortal } from "./tile-toolbar.tsx";
import type { RmdBackend } from "../lib/rmd/demo.ts";
import { consoleUrlFor, type RmdTile } from "../lib/rmd/client.ts";
import { codeToHid, domButtonToProto, modifierMask } from "../lib/rmd/input.ts";
import { RmdViewerSession, type RmdViewerState } from "../lib/rmd/viewer.ts";
import { mapZoomedPoint, zoomRect } from "../lib/rmd/transfer.ts";

export interface RmdTileHooks {
  rmd: RmdBackend;
  onOpenConsole(url: string): void;
}

function normalizedPoint(
  video: HTMLVideoElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } | undefined {
  const rect = video.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return undefined;
  const vw = video.videoWidth || rect.width;
  const vh = video.videoHeight || rect.height;
  const boxAspect = rect.width / rect.height;
  const vidAspect = vw / vh;
  let drawW = rect.width;
  let drawH = rect.height;
  let offX = 0;
  let offY = 0;
  if (vidAspect > boxAspect) {
    drawH = rect.width / vidAspect;
    offY = (rect.height - drawH) / 2;
  } else {
    drawW = rect.height * vidAspect;
    offX = (rect.width - drawW) / 2;
  }
  const x = (clientX - rect.left - offX) / drawW;
  const y = (clientY - rect.top - offY) / drawH;
  return {
    x: Math.max(0, Math.min(1, x)),
    y: Math.max(0, Math.min(1, y)),
  };
}

export function RmdBody(props: {
  tile: RmdTile;
  focused: boolean;
  hooks: RmdTileHooks;
  toolbarHost?: HTMLElement | null;
  toolbarActive?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sessionRef = useRef<RmdViewerSession | null>(null);
  const [connectSeq, setConnectSeq] = useState(0);
  const [pwDraft, setPwDraft] = useState("");
  const [rememberPw, setRememberPw] = useState(true);
  const [zoomScale, setZoomScale] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0.5, y: 0.5 });
  const [dragOver, setDragOver] = useState(false);
  const [state, setState] = useState<RmdViewerState>({
    phase: "connecting",
    status: "Connecting…",
    displays: [],
    viewOnly: false,
    audioMuted: true,
    autoClipboard: true,
    autoReconnect: true,
    stats: {},
    crispTile: null,
    transfers: [],
  });

  const activeZoomRect = useMemo(
    () => zoomRect(zoomScale, pan.x, pan.y),
    [zoomScale, pan.x, pan.y],
  );

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const session = new RmdViewerSession({
      serverUrl: props.tile.serverUrl,
      hostId: props.tile.hostId,
      transport: {
        fetchIce: (s) => props.hooks.rmd.rmdIce(s),
        mintWsTicket: (s) => props.hooks.rmd.rmdWsTicket(s),
        ...(props.hooks.rmd.rmdGetHostPassword
          ? {
            getSavedPassword: (s, id) =>
              props.hooks.rmd.rmdGetHostPassword!({
                serverUrl: s,
                deviceId: id,
              }),
          }
          : {}),
      },
      video,
      onState: setState,
    });
    sessionRef.current = session;
    void session.start();
    return () => {
      session.close();
      if (sessionRef.current === session) sessionRef.current = null;
    };
  }, [props.tile.serverUrl, props.tile.hostId, props.hooks.rmd, connectSeq]);

  // Propagate zoom viewport + crisp PNG tile hints whenever zoom/pan changes.
  useEffect(() => {
    if (state.phase !== "connected") return;
    const rect = surfaceRef.current?.getBoundingClientRect();
    const dpr = globalThis.devicePixelRatio || 1;
    sessionRef.current?.setZoomViewport(
      activeZoomRect,
      (rect?.width ?? 1280) * dpr,
      (rect?.height ?? 800) * dpr,
    );
  }, [state.phase, activeZoomRect]);

  useEffect(() => {
    if (props.focused && state.phase === "connected") {
      surfaceRef.current?.focus();
      if (state.autoClipboard) {
        void globalThis.navigator?.clipboard?.readText().then((txt) => {
          if (txt) sessionRef.current?.sendClipboardText(txt);
        }).catch(() => {});
      }
    }
  }, [props.focused, state.phase, state.autoClipboard]);

  const sendClipboard = useCallback(() => {
    void globalThis.navigator?.clipboard?.readText().then((txt) => {
      if (txt) sessionRef.current?.sendClipboardText(txt);
    }).catch(() => {});
  }, []);

  const uploadFiles = useCallback(async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || !sessionRef.current) return;
    for (const file of Array.from(fileList)) {
      const buf = new Uint8Array(await file.arrayBuffer());
      await sessionRef.current.sendFile({
        name: file.name,
        mime: file.type || "application/octet-stream",
        data: buf,
      });
    }
  }, []);

  const adjustZoom = (delta: number) => {
    setZoomScale((prev) => {
      const next = Math.max(1, Math.min(4, Math.round((prev + delta) * 4) / 4));
      if (next === 1) setPan({ x: 0.5, y: 0.5 });
      return next;
    });
  };

  const mapPoint = (clientX: number, clientY: number) => {
    const video = videoRef.current;
    if (!video) return undefined;
    const pt = normalizedPoint(video, clientX, clientY);
    if (!pt) return undefined;
    return zoomScale > 1.001 ? mapZoomedPoint(pt, activeZoomRect) : pt;
  };

  const onKey = (pressed: boolean) =>
  (e: {
    code?: string;
    shiftKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    metaKey: boolean;
    getModifierState?(k: string): boolean;
    preventDefault(): void;
    stopPropagation(): void;
  }) => {
    if (state.phase !== "connected" || state.viewOnly) return;
    const hid = e.code ? codeToHid(e.code) : undefined;
    if (hid === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    sessionRef.current?.sendKey(
      hid,
      pressed,
      modifierMask({
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        capsLock: e.getModifierState?.("CapsLock") ?? false,
      }),
    );
  };

  const statsText = [
    state.stats.fps !== undefined ? `${state.stats.fps} fps` : "",
    state.stats.rttMs !== undefined ? `${state.stats.rttMs} ms` : "",
    state.stats.codec ?? "",
  ].filter(Boolean).join(" · ");

  return (
    <div class="rmd-tile-body" data-testid="rmd-tile-body">
      <TileToolbarPortal
        host={props.toolbarHost}
        active={props.toolbarActive}
      >
        <div class="rmd-tile-toolbar">
          <span class={`rmd-status-dot rmd-phase-${state.phase}`} />
          <span class="rmd-status-text" data-testid="rmd-status-text">
            {state.status}
          </span>
          {statsText && (
            <span
              class="rmd-relay-note"
              data-testid="rmd-stats-hud"
              title="Live stream metrics"
            >
              {statsText}
            </span>
          )}
          {state.relayNote && (
            <span class="rmd-relay-note" title={state.relayNote}>
              STUN
            </span>
          )}
          <span class="rmd-toolbar-spacer" />
          {state.displays.length > 1 && (
            <select
              class="rmd-toolbar-select"
              aria-label="Remote display"
              onChange={(e) =>
                sessionRef.current?.selectDisplay(
                  Number((e.currentTarget as HTMLSelectElement).value),
                )}
            >
              {state.displays.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name || `Display ${d.id}`} ({d.width}×{d.height})
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            class={`rmd-toolbar-btn${!state.audioMuted ? " is-active" : ""}`}
            title={state.audioMuted ? "Unmute host audio" : "Mute host audio"}
            data-testid="rmd-audio-btn"
            onClick={() => sessionRef.current?.setAudioMuted(!state.audioMuted)}
          >
            {state.audioMuted ? "🔇 Audio" : "🔊 Audio"}
          </button>
          <button
            type="button"
            class="rmd-toolbar-btn"
            title="Zoom out"
            disabled={zoomScale <= 1}
            onClick={() => adjustZoom(-0.5)}
          >
            −
          </button>
          <button
            type="button"
            class={`rmd-toolbar-btn${zoomScale > 1 ? " is-active" : ""}`}
            title="Reset zoom to 100%"
            onClick={() => {
              setZoomScale(1);
              setPan({ x: 0.5, y: 0.5 });
            }}
          >
            {Math.round(zoomScale * 100)}%
          </button>
          <button
            type="button"
            class="rmd-toolbar-btn"
            title="Zoom in (enables crisp viewport tiles)"
            disabled={zoomScale >= 4}
            onClick={() => adjustZoom(0.5)}
          >
            +
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            style={{ display: "none" }}
            onChange={(e) => {
              void uploadFiles(e.currentTarget.files);
              e.currentTarget.value = "";
            }}
          />
          <button
            type="button"
            class="rmd-toolbar-btn"
            title="Send file(s) to host over E2E data channel (or drag & drop onto screen)"
            data-testid="rmd-upload-btn"
            disabled={state.phase !== "connected"}
            onClick={() => fileInputRef.current?.click()}
          >
            ↑ File
          </button>
          <button
            type="button"
            class={`rmd-toolbar-btn${state.autoClipboard ? " is-active" : ""}`}
            title="Toggle automatic bidirectional clipboard sync"
            onClick={() =>
              sessionRef.current?.setAutoClipboard(!state.autoClipboard)}
          >
            {state.autoClipboard ? "Clip: Auto" : "Clip: Off"}
          </button>
          <button
            type="button"
            class="rmd-toolbar-btn"
            title="Send local clipboard text to host now"
            onClick={sendClipboard}
          >
            Send clip
          </button>
          <button
            type="button"
            class="rmd-toolbar-btn"
            title="Send Ctrl+Alt+Del to remote host"
            disabled={state.phase !== "connected" || state.viewOnly}
            onClick={() => sessionRef.current?.sendSpecialCombo("ctrl-alt-del")}
          >
            Ctrl+Alt+Del
          </button>
          <button
            type="button"
            class={`rmd-toolbar-btn${state.viewOnly ? " is-active" : ""}`}
            onClick={() => sessionRef.current?.setViewOnly(!state.viewOnly)}
          >
            {state.viewOnly ? "View only" : "Control"}
          </button>
          <button
            type="button"
            class="rmd-toolbar-btn"
            onClick={() => setConnectSeq((n) => n + 1)}
          >
            Reconnect
          </button>
          <button
            type="button"
            class="rmd-toolbar-btn"
            title="Open web console in a Qutty web tile"
            onClick={() =>
              props.hooks.onOpenConsole(consoleUrlFor(props.tile.serverUrl))}
          >
            Console
          </button>
        </div>
      </TileToolbarPortal>

      {state.transfers.length > 0 && (
        <div
          class="rmd-tile-toolbar"
          data-testid="rmd-transfers-bar"
          style={{ gap: "8px", flexWrap: "wrap" }}
        >
          {state.transfers.slice(-3).map((tr) => {
            const pct = tr.size > 0
              ? Math.min(100, Math.round((tr.transferred / tr.size) * 100))
              : 100;
            return (
              <span key={tr.id} class="rmd-relay-note">
                {tr.direction === "upload" ? "↑" : "↓"} {tr.name}{" "}
                {tr.status === "transferring"
                  ? `${pct}%`
                  : tr.status === "done"
                  ? "✓"
                  : tr.error ?? tr.status}
                {tr.status === "transferring" && (
                  <button
                    type="button"
                    class="rmd-toolbar-btn"
                    style={{ marginLeft: "4px", padding: "0 4px" }}
                    onClick={() => sessionRef.current?.cancelTransfer(tr.id)}
                  >
                    ×
                  </button>
                )}
              </span>
            );
          })}
        </div>
      )}

      <div
        class="rmd-viewport"
        ref={surfaceRef}
        tabIndex={0}
        style={dragOver
          ? { outline: "2px dashed var(--accent)", outlineOffset: "-4px" }
          : undefined}
        onKeyDown={onKey(true)}
        onKeyUp={onKey(false)}
        onContextMenu={(e) => e.preventDefault()}
        onDragOver={(e: { preventDefault(): void }) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(
          e: { preventDefault(): void; dataTransfer?: DataTransfer | null },
        ) => {
          e.preventDefault();
          setDragOver(false);
          const dt = e.dataTransfer;
          if (dt?.files?.length) void uploadFiles(dt.files);
        }}
        onPointerMove={(e) => {
          if (state.phase !== "connected") return;
          const pt = mapPoint(e.clientX, e.clientY);
          if (pt) sessionRef.current?.sendMouseMove(pt.x, pt.y);
        }}
        onPointerDown={(e) => {
          surfaceRef.current?.focus();
          if (state.phase !== "connected") return;
          const btn = domButtonToProto(e.button);
          const pt = mapPoint(e.clientX, e.clientY);
          if (btn && pt) {
            sessionRef.current?.sendMouseButton(
              btn,
              true,
              pt.x,
              pt.y,
            );
          }
        }}
        onPointerUp={(e) => {
          if (state.phase !== "connected") return;
          const btn = domButtonToProto(e.button);
          const pt = mapPoint(e.clientX, e.clientY);
          if (btn && pt) {
            sessionRef.current?.sendMouseButton(btn, false, pt.x, pt.y);
          }
        }}
        onWheel={(e) => {
          if (state.phase !== "connected") return;
          e.preventDefault();
          const we = e as unknown as WheelEvent;
          // Ctrl/Meta + wheel adjusts zoom; plain wheel scrolls remote host.
          if (we.ctrlKey || we.metaKey) {
            adjustZoom(we.deltaY < 0 ? 0.25 : -0.25);
            return;
          }
          sessionRef.current?.sendMouseScroll(
            -(we.deltaX ?? 0) / 120,
            -(we.deltaY ?? 0) / 120,
          );
        }}
      >
        <video
          ref={videoRef}
          class="rmd-video"
          autoPlay
          playsInline
          muted={state.audioMuted}
        />

        {state.crispTile && (
          <img
            src={state.crispTile.dataUrl}
            alt=""
            aria-hidden="true"
            data-testid="rmd-crisp-tile"
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              objectFit: "contain",
              pointerEvents: "none",
            }}
          />
        )}

        {state.phase === "password" && (
          <form
            class="rmd-overlay-card"
            onSubmit={(e) => {
              e.preventDefault();
              if (!pwDraft) return;
              if (rememberPw && props.hooks.rmd.rmdSaveHostPassword) {
                void props.hooks.rmd.rmdSaveHostPassword({
                  serverUrl: props.tile.serverUrl,
                  deviceId: props.tile.hostId,
                  password: pwDraft,
                }).catch(() => {});
              }
              sessionRef.current?.submitPassword(pwDraft);
              setPwDraft("");
            }}
          >
            <strong>
              Host verified{state.sas ? ` (SAS ${state.sas})` : ""}
            </strong>
            <p class="field-hint">{state.status}</p>
            <input
              type="password"
              class="field-input"
              placeholder="Connection password"
              value={pwDraft}
              autoFocus
              onInput={(e) =>
                setPwDraft((e.currentTarget as HTMLInputElement).value)}
            />
            <label class="field-check">
              <input
                type="checkbox"
                checked={rememberPw}
                onChange={(e) =>
                  setRememberPw((e.currentTarget as HTMLInputElement).checked)}
              />
              <span>Remember in OS Keychain</span>
            </label>
            <button type="submit" class="btn-primary">Unlock session</button>
          </form>
        )}

        {(state.phase === "refused" ||
          (state.phase === "disconnected" && state.error)) && (
          <div class="rmd-overlay-card" role="alert">
            <strong>
              {state.phase === "refused"
                ? "Host verification refused"
                : "Disconnected"}
            </strong>
            <p class="field-hint">{state.error}</p>
            <button
              type="button"
              class="btn-quiet"
              onClick={() =>
                setConnectSeq((n) =>
                  n + 1
                )}
            >
              Retry
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
