// Built-in ReachMyDevice remote desktop viewer tile (rendered inside TileCluster).

import { useCallback, useEffect, useRef, useState } from "denext";
import type { RmdBackend } from "../lib/rmd/demo.ts";
import { consoleUrlFor, type RmdTile } from "../lib/rmd/client.ts";
import { codeToHid, domButtonToProto, modifierMask } from "../lib/rmd/input.ts";
import { RmdViewerSession, type RmdViewerState } from "../lib/rmd/viewer.ts";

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
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const sessionRef = useRef<RmdViewerSession | null>(null);
  const [connectSeq, setConnectSeq] = useState(0);
  const [pwDraft, setPwDraft] = useState("");
  const [state, setState] = useState<RmdViewerState>({
    phase: "connecting",
    status: "Connecting…",
    displays: [],
    viewOnly: false,
  });

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const session = new RmdViewerSession({
      serverUrl: props.tile.serverUrl,
      hostId: props.tile.hostId,
      transport: {
        fetchIce: (s) => props.hooks.rmd.rmdIce(s),
        mintWsTicket: (s) => props.hooks.rmd.rmdWsTicket(s),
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

  useEffect(() => {
    if (props.focused && state.phase === "connected") {
      surfaceRef.current?.focus();
    }
  }, [props.focused, state.phase]);

  const sendClipboard = useCallback(() => {
    void globalThis.navigator?.clipboard?.readText().then((txt) => {
      if (txt) sessionRef.current?.sendClipboardText(txt);
    }).catch(() => {});
  }, []);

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

  return (
    <div class="rmd-tile-body" data-testid="rmd-tile-body">
      <div class="rmd-tile-toolbar">
        <span class={`rmd-status-dot rmd-phase-${state.phase}`} />
        <span class="rmd-status-text" data-testid="rmd-status-text">
          {state.status}
        </span>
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
          class={`rmd-toolbar-btn${state.viewOnly ? " is-active" : ""}`}
          onClick={() => sessionRef.current?.setViewOnly(!state.viewOnly)}
        >
          {state.viewOnly ? "View only" : "Control"}
        </button>
        <button
          type="button"
          class="rmd-toolbar-btn"
          title="Send local clipboard text to host"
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

      <div
        class="rmd-viewport"
        ref={surfaceRef}
        tabIndex={0}
        onKeyDown={onKey(true)}
        onKeyUp={onKey(false)}
        onContextMenu={(e) => e.preventDefault()}
        onPointerMove={(e) => {
          const video = videoRef.current;
          if (!video || state.phase !== "connected") return;
          const pt = normalizedPoint(video, e.clientX, e.clientY);
          if (pt) sessionRef.current?.sendMouseMove(pt.x, pt.y);
        }}
        onPointerDown={(e) => {
          surfaceRef.current?.focus();
          const video = videoRef.current;
          if (!video || state.phase !== "connected") return;
          const btn = domButtonToProto(e.button);
          const pt = normalizedPoint(video, e.clientX, e.clientY);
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
          const video = videoRef.current;
          if (!video || state.phase !== "connected") return;
          const btn = domButtonToProto(e.button);
          const pt = normalizedPoint(video, e.clientX, e.clientY);
          if (btn && pt) {
            sessionRef.current?.sendMouseButton(btn, false, pt.x, pt.y);
          }
        }}
        onWheel={(e) => {
          if (state.phase !== "connected") return;
          e.preventDefault();
          const we = e as unknown as WheelEvent;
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
          muted
        />

        {state.phase === "password" && (
          <form
            class="rmd-overlay-card"
            onSubmit={(e) => {
              e.preventDefault();
              if (!pwDraft) return;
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
