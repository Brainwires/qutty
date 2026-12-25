// Built-in VNC (RFB 3.3/3.7/3.8) viewer tile rendered inside TileCluster.
//
// Connects either over Qutty's desktop TCP bridge (`host:port`, zero `--allow-net` needed) or
// directly over WebSocket (`ws://` / `wss://`, e.g. websockify / noVNC). Decodes Raw, CopyRect,
// and DesktopSize updates onto a crisp `<canvas>` and forwards mouse, scroll, clipboard, and
// X11 keysym keyboard events.

import { useCallback, useEffect, useRef, useState } from "denext";
import { TileToolbarPortal } from "./tile-toolbar.tsx";
import type { RemoteBackend } from "../lib/remote/demo.ts";
import type { VncTile } from "../lib/remote/store.ts";
import {
  domKeyToKeysym,
  RfbClient,
  type VncQualityProfile,
} from "../lib/remote/rfb.ts";

export interface VncTileHooks {
  remote: RemoteBackend;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function canvasPoint(
  canvas: HTMLCanvasElement,
  fbW: number,
  fbH: number,
  clientX: number,
  clientY: number,
): { x: number; y: number } | undefined {
  if (fbW <= 0 || fbH <= 0) return undefined;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return undefined;
  const boxAspect = rect.width / rect.height;
  const fbAspect = fbW / fbH;
  let drawW = rect.width;
  let drawH = rect.height;
  let offX = 0;
  let offY = 0;
  if (fbAspect > boxAspect) {
    drawH = rect.width / fbAspect;
    offY = (rect.height - drawH) / 2;
  } else {
    drawW = rect.height * fbAspect;
    offX = (rect.width - drawW) / 2;
  }
  const nx = Math.max(0, Math.min(1, (clientX - rect.left - offX) / drawW));
  const ny = Math.max(0, Math.min(1, (clientY - rect.top - offY) / drawH));
  return { x: nx * fbW, y: ny * fbH };
}

type VncPhase = "connecting" | "password" | "connected" | "error";

export interface VncTcpEvent {
  readonly sessionId: string;
  readonly kind: "data" | "error" | "close";
  readonly dataBase64?: string;
  readonly message?: string;
}

/**
 * Buffers `onRemoteVnc` events arriving before `remoteVncConnect` resolves its `sessionId`
 * (such as the server's initial RFB `ServerVersion` bytes), then flushes matching queued events
 * in FIFO order once `bind(sessionId)` is called.
 */
export class VncTcpEventBuffer {
  #sessionId: string | undefined;
  #pending: VncTcpEvent[] = [];
  #closed = false;
  readonly #onEvent: (ev: VncTcpEvent) => void;

  constructor(onEvent: (ev: VncTcpEvent) => void) {
    this.#onEvent = onEvent;
  }

  push(ev: VncTcpEvent): void {
    if (this.#closed) return;
    if (this.#sessionId === undefined) {
      this.#pending.push(ev);
      if (this.#pending.length > 512) this.#pending.shift();
      return;
    }
    if (ev.sessionId === this.#sessionId) {
      this.#onEvent(ev);
    }
  }

  bind(sessionId: string): void {
    if (this.#closed) return;
    this.#sessionId = sessionId;
    const queued = this.#pending.splice(0);
    for (const ev of queued) {
      if (this.#closed) return;
      if (ev.sessionId === sessionId) {
        this.#onEvent(ev);
      }
    }
  }

  dispose(): void {
    this.#closed = true;
    this.#pending.length = 0;
  }
}

export function VncBody(props: {
  tile: VncTile;
  focused: boolean;
  hooks: VncTileHooks;
  toolbarHost?: HTMLElement | null;
  toolbarActive?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const rfbRef = useRef<RfbClient | null>(null);
  const buttonsRef = useRef(0);
  const [connectSeq, setConnectSeq] = useState(0);
  const [phase, setPhase] = useState<VncPhase>("connecting");
  const [status, setStatus] = useState("Connecting…");
  const [error, setError] = useState<string | null>(null);
  const [viewOnly, setViewOnly] = useState(props.tile.viewOnly === true);
  const [quality, setQuality] = useState<VncQualityProfile>("auto");
  const [scaleMode, setScaleMode] = useState<"fit" | "actual">("fit");
  const [activeEnc, setActiveEnc] = useState<string | null>(null);
  const [tlsLabel, setTlsLabel] = useState<string | null>(
    props.tile.wsUrl?.startsWith("wss://") ? "WSS TLS" : null,
  );
  const [pwDraft, setPwDraft] = useState("");
  const [rememberPw, setRememberPw] = useState(
    Boolean(props.tile.connectionId),
  );
  const [fbSize, setFbSize] = useState<{ w: number; h: number }>({
    w: 0,
    h: 0,
  });

  useEffect(() => {
    let alive = true;
    let tcpSessionId: string | undefined;
    let ws: WebSocket | undefined;
    let unsubTcp: (() => void) | undefined;
    let tcpBuffer: VncTcpEventBuffer | undefined;

    setPhase("connecting");
    setError(null);
    setStatus(
      props.tile.wsUrl
        ? `Connecting via WebSocket…`
        : `Connecting to ${props.tile.host}:${props.tile.port}…`,
    );

    const sendRaw = (bytes: Uint8Array) => {
      if (!alive) return;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(bytes.slice());
      } else if (tcpSessionId) {
        void props.hooks.remote.remoteVncSend(
          tcpSessionId,
          bytesToBase64(bytes),
        ).catch(() => {});
      }
    };

    const startClient = (savedPassword?: string) => {
      const rfb = new RfbClient({
        shared: props.tile.shared !== false,
        quality,
        ...(props.tile.username ? { username: props.tile.username } : {}),
        ...(savedPassword !== undefined ? { password: savedPassword } : {}),
        callbacks: {
          send: sendRaw,
          onStartTls: !props.tile.wsUrl
            ? (_sub, label) => {
              if (!alive || !tcpSessionId) return;
              setStatus(`Upgrading to ${label}…`);
              void props.hooks.remote.remoteVncStartTls(
                tcpSessionId,
                props.tile.host,
              ).then(() => {
                if (alive) rfb.completeTlsUpgrade();
              }).catch((err) => {
                if (!alive) return;
                setPhase("error");
                setError(err instanceof Error ? err.message : String(err));
                setStatus("TLS handshake failed");
              });
            }
            : undefined,
          onTlsActive: (label) => {
            if (alive) setTlsLabel(label);
          },
          onEncodingUsed: (encName) => {
            if (alive) setActiveEnc(encName);
          },
          onPasswordRequired: () => {
            if (!alive) return;
            setPhase("password");
            setStatus("VNC password required");
          },
          onReady: ({ width, height, name }) => {
            if (!alive) return;
            const canvas = canvasRef.current;
            if (canvas) {
              canvas.width = width;
              canvas.height = height;
            }
            setFbSize({ w: width, h: height });
            setPhase("connected");
            setStatus(`${name || props.tile.name} (${width}×${height})`);
          },
          onResize: (width, height) => {
            if (!alive) return;
            const canvas = canvasRef.current;
            if (canvas) {
              canvas.width = width;
              canvas.height = height;
            }
            setFbSize({ w: width, h: height });
            setStatus(
              `${rfb.desktopName || props.tile.name} (${width}×${height})`,
            );
          },
          onRawRect: (x, y, width, height, rgba) => {
            const ctx = canvasRef.current?.getContext("2d");
            if (!ctx || width <= 0 || height <= 0) return;
            const img = new ImageData(
              new Uint8ClampedArray(rgba),
              width,
              height,
            );
            ctx.putImageData(img, x, y);
          },
          onEncodedRect: (x, y, width, height, mime, bytes) => {
            const ctx = canvasRef.current?.getContext("2d");
            if (!ctx || width <= 0 || height <= 0) return;
            const copy = new Uint8Array(bytes.byteLength);
            copy.set(bytes);
            const blob = new Blob([copy], { type: mime });
            if (typeof createImageBitmap === "function") {
              void createImageBitmap(blob).then((bmp) => {
                if (alive) ctx.drawImage(bmp, x, y, width, height);
                bmp.close();
              }).catch(() => {});
            }
          },
          onCopyRect: (srcX, srcY, x, y, width, height) => {
            const canvas = canvasRef.current;
            const ctx = canvas?.getContext("2d");
            if (!canvas || !ctx || width <= 0 || height <= 0) return;
            ctx.drawImage(
              canvas,
              srcX,
              srcY,
              width,
              height,
              x,
              y,
              width,
              height,
            );
          },
          onClipboard: (text) => {
            void globalThis.navigator?.clipboard?.writeText(text).catch(
              () => {},
            );
          },
          onError: (msg) => {
            if (!alive) return;
            setPhase("error");
            setError(msg);
            setStatus("Disconnected");
          },
        },
      });
      rfbRef.current = rfb;
      return rfb;
    };

    void (async () => {
      let savedPw: string | undefined;
      if (props.tile.connectionId) {
        const res = await props.hooks.remote.remoteVncSavedPassword(
          props.tile.connectionId,
        ).catch(() => ({ password: undefined }));
        savedPw = res.password;
      }
      if (!alive) return;

      const rfb = startClient(savedPw);

      if (props.tile.wsUrl) {
        try {
          ws = new WebSocket(props.tile.wsUrl, ["binary"]);
          ws.binaryType = "arraybuffer";
          ws.onmessage = (ev) => {
            if (!alive) return;
            if (ev.data instanceof ArrayBuffer) {
              rfb.feed(new Uint8Array(ev.data));
            }
          };
          ws.onerror = () => {
            if (!alive) return;
            setPhase("error");
            setError(`WebSocket error connecting to ${props.tile.wsUrl}`);
            setStatus("Disconnected");
          };
          ws.onclose = () => {
            if (!alive) return;
            setPhase((p) => (p === "error" ? p : "error"));
            setError((e) => e ?? "VNC WebSocket connection closed");
            setStatus("Disconnected");
          };
        } catch (e) {
          setPhase("error");
          setError(e instanceof Error ? e.message : String(e));
        }
        return;
      }

      try {
        tcpBuffer = new VncTcpEventBuffer((ev) => {
          if (!alive) return;
          if (ev.kind === "data" && ev.dataBase64) {
            rfb.feed(base64ToBytes(ev.dataBase64));
          } else if (ev.kind === "error") {
            setPhase("error");
            setError(ev.message ?? "VNC connection error");
            setStatus("Disconnected");
          } else if (ev.kind === "close") {
            setPhase((p) => (p === "error" ? p : "error"));
            setError((e) => e ?? "Remote VNC server closed the connection");
            setStatus("Disconnected");
          }
        });
        unsubTcp = props.hooks.remote.onRemoteVnc((ev) => {
          tcpBuffer?.push(ev);
        });
        const connected = await props.hooks.remote.remoteVncConnect({
          host: props.tile.host,
          port: props.tile.port,
          ...(props.tile.connectionId
            ? { connectionId: props.tile.connectionId }
            : {}),
          ...(props.tile.tls ? { tls: true } : {}),
        });
        if (!alive) {
          tcpBuffer.dispose();
          void props.hooks.remote.remoteVncDisconnect(connected.sessionId)
            .catch(() => {});
          return;
        }
        tcpSessionId = connected.sessionId;
        tcpBuffer.bind(connected.sessionId);
      } catch (e) {
        tcpBuffer?.dispose();
        if (!alive) return;
        setPhase("error");
        setError(e instanceof Error ? e.message : String(e));
        setStatus("Connection failed");
      }
    })();

    return () => {
      alive = false;
      rfbRef.current = null;
      tcpBuffer?.dispose();
      unsubTcp?.();
      try {
        ws?.close();
      } catch { /* closing */ }
      if (tcpSessionId) {
        void props.hooks.remote.remoteVncDisconnect(tcpSessionId).catch(
          () => {},
        );
      }
    };
  }, [
    props.tile.host,
    props.tile.port,
    props.tile.wsUrl,
    props.tile.connectionId,
    props.tile.shared,
    props.hooks.remote,
    connectSeq,
  ]);

  useEffect(() => {
    if (props.focused && phase === "connected") {
      surfaceRef.current?.focus();
    }
  }, [props.focused, phase]);

  const sendClipboard = useCallback(() => {
    void globalThis.navigator?.clipboard?.readText().then((txt) => {
      if (txt) rfbRef.current?.sendClipboard(txt);
    }).catch(() => {});
  }, []);

  const updatePointer = (
    e: { clientX: number; clientY: number; buttons?: number },
    overrideMask?: number,
  ) => {
    if (phase !== "connected" || viewOnly) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const pt = canvasPoint(canvas, fbSize.w, fbSize.h, e.clientX, e.clientY);
    if (!pt) return;
    const mask = overrideMask !== undefined ? overrideMask : buttonsRef.current;
    rfbRef.current?.sendPointerEvent(mask, pt.x, pt.y);
  };

  const domButtonsToVncMask = (buttons: number): number => {
    let m = 0;
    if (buttons & 1) m |= 1; // left
    if (buttons & 4) m |= 2; // middle
    if (buttons & 2) m |= 4; // right
    return m;
  };

  const onKey = (down: boolean) =>
  (e: {
    key?: string;
    code?: string;
    preventDefault(): void;
    stopPropagation(): void;
  }) => {
    if (phase !== "connected" || viewOnly || !e.key) return;
    const ks = domKeyToKeysym(e.key, e.code);
    if (ks === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    rfbRef.current?.sendKeyEvent(ks, down);
  };

  return (
    <div class="rmd-tile-body" data-testid="vnc-tile-body">
      <TileToolbarPortal
        host={props.toolbarHost}
        active={props.toolbarActive}
      >
        <div class="rmd-tile-toolbar">
          <span
            class={`rmd-status-dot rmd-phase-${
              phase === "error" ? "disconnected" : phase
            }`}
          />
          <span class="rmd-status-text" data-testid="vnc-status-text">
            {status}
          </span>
          {tlsLabel && (
            <span
              class="remote-pill"
              title={tlsLabel}
              data-testid="vnc-tls-pill"
            >
              TLS
            </span>
          )}
          {activeEnc && (
            <span
              class="remote-pill"
              title={`Active RFB encoding: ${activeEnc}`}
              data-testid="vnc-enc-pill"
            >
              {activeEnc}
            </span>
          )}
          <span class="rmd-toolbar-spacer" />
          <select
            class="rmd-toolbar-btn"
            aria-label="VNC quality profile"
            data-testid="vnc-quality-select"
            value={quality}
            onChange={(e) => {
              const next = (e.currentTarget as HTMLSelectElement)
                .value as VncQualityProfile;
              setQuality(next);
              rfbRef.current?.setQualityProfile(next);
            }}
          >
            <option value="auto">Auto (Tight/ZRLE)</option>
            <option value="high">High Quality</option>
            <option value="low">Low Bandwidth</option>
            <option value="raw">Raw</option>
          </select>
          <button
            type="button"
            class={`rmd-toolbar-btn${
              scaleMode === "actual" ? " is-active" : ""
            }`}
            title="Toggle Fit vs 1:1 native pixel scaling"
            onClick={() =>
              setScaleMode((m) => (m === "fit" ? "actual" : "fit"))}
          >
            {scaleMode === "fit" ? "Fit" : "1:1"}
          </button>
          <button
            type="button"
            class={`rmd-toolbar-btn${viewOnly ? " is-active" : ""}`}
            onClick={() => setViewOnly((v) => !v)}
          >
            {viewOnly ? "View only" : "Control"}
          </button>
          <button
            type="button"
            class="rmd-toolbar-btn"
            title="Send Ctrl+Alt+Delete to remote host"
            disabled={phase !== "connected" || viewOnly}
            onClick={() => rfbRef.current?.sendCtrlAltDel()}
          >
            Ctrl+Alt+Del
          </button>
          <button
            type="button"
            class="rmd-toolbar-btn"
            title="Send local clipboard text to host"
            disabled={phase !== "connected"}
            onClick={sendClipboard}
          >
            Send clip
          </button>
          <button
            type="button"
            class="rmd-toolbar-btn"
            onClick={() => setConnectSeq((n) => n + 1)}
          >
            Reconnect
          </button>
          {props.tile.host && (
            <button
              type="button"
              class="rmd-toolbar-btn"
              title="Open in macOS Screen Sharing / OS VNC viewer"
              onClick={() =>
                void props.hooks.remote.remoteLaunchVncExternal({
                  host: props.tile.host,
                  port: props.tile.port,
                  ...(props.tile.username
                    ? { username: props.tile.username }
                    : {}),
                }).catch(() => {})}
            >
              System Viewer
            </button>
          )}
        </div>
      </TileToolbarPortal>

      <div
        class="rmd-viewport"
        ref={surfaceRef}
        tabIndex={0}
        onKeyDown={onKey(true)}
        onKeyUp={onKey(false)}
        onContextMenu={(e) => e.preventDefault()}
        onPointerMove={(e) => updatePointer(e)}
        onPointerDown={(e) => {
          surfaceRef.current?.focus();
          const m = domButtonsToVncMask(
            (e as unknown as PointerEvent).buttons ?? 0,
          );
          buttonsRef.current = m;
          updatePointer(e, m);
        }}
        onPointerUp={(e) => {
          const m = domButtonsToVncMask(
            (e as unknown as PointerEvent).buttons ?? 0,
          );
          buttonsRef.current = m;
          updatePointer(e, m);
        }}
        onWheel={(e) => {
          if (phase !== "connected" || viewOnly) return;
          e.preventDefault();
          const we = e as unknown as WheelEvent;
          const bit = we.deltaY < 0 ? 8 : we.deltaY > 0 ? 16 : 0;
          if (!bit) return;
          updatePointer(we, buttonsRef.current | bit);
          updatePointer(we, buttonsRef.current);
        }}
      >
        <canvas
          ref={canvasRef}
          class={`rmd-video${
            scaleMode === "actual" ? " vnc-video-actual" : ""
          }`}
        />

        {phase === "password" && (
          <form
            class="rmd-overlay-card"
            onSubmit={(e) => {
              e.preventDefault();
              if (!pwDraft) return;
              if (rememberPw && props.tile.connectionId) {
                void props.hooks.remote.remoteVncSavePassword(
                  props.tile.connectionId,
                  pwDraft,
                ).catch(() => {});
              }
              rfbRef.current?.submitPassword(pwDraft, props.tile.username);
              setPwDraft("");
              setPhase("connecting");
              setStatus("Authenticating…");
            }}
          >
            <strong>VNC Password</strong>
            <p class="field-hint">
              Enter the VNC password for {props.tile.host}:{props.tile.port}.
            </p>
            <input
              type="password"
              class="field-input"
              placeholder="VNC password"
              value={pwDraft}
              autoFocus
              onInput={(e) =>
                setPwDraft((e.currentTarget as HTMLInputElement).value)}
            />
            {props.tile.connectionId && (
              <label class="remote-check">
                <input
                  type="checkbox"
                  checked={rememberPw}
                  onChange={(e) =>
                    setRememberPw(
                      (e.currentTarget as HTMLInputElement).checked,
                    )}
                />
                Save password in OS Keychain
              </label>
            )}
            <button type="submit" class="btn-primary">Connect</button>
          </form>
        )}

        {phase === "error" && error && (
          <div class="rmd-overlay-card" role="alert">
            <strong>VNC Disconnected</strong>
            <p class="field-hint">{error}</p>
            <div class="rmd-inline-group">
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
              {props.tile.host && (
                <button
                  type="button"
                  class="btn-quiet"
                  onClick={() =>
                    void props.hooks.remote.remoteLaunchVncExternal({
                      host: props.tile.host,
                      port: props.tile.port,
                      ...(props.tile.username
                        ? { username: props.tile.username }
                        : {}),
                    }).catch(() => {})}
                >
                  Open in System Viewer
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
