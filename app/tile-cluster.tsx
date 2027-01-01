// The tile cluster: one absolutely positioned tile per terminal, in one container, keyed by id
// and rendered in creation order (never MRU order) so React never moves a tile's DOM node — the
// xterm instance inside stays alive across every re-layout. Position comes from
// `transform: translate()` + width/height, which CSS transitions animate.
//
// A tile not in the layout (overflow) stays mounted but goes through leaving → parked
// (display:none); coming back it goes parked → entering (no transition, at its new rect) →
// shown, which is also how a new terminal animates in.
//
// SSH tiles add a badge and their host tint (`data-tint`), plus whatever the workspace renders
// into the header (`renderHeadLead` on the left, `renderHeadActions` on the right) and over the
// terminal (`renderOverlay`). The tiles input is broadcast to (`broadcastIds`) wear a loud border. A tile the agent
// hub knows an agent harness for (`agentOf`) shows the agent's hub name, its status (busy, idle,
// waiting for the user) and how many messages wait for it.
//
// Scaled inactive tiles (Settings → Inactive tiles: scale): every tile's terminal body is laid
// out at the focused tile's body size, so the terminal manager fits every terminal to that one
// size and a focus change never changes a host's size (nothing to refit, no PTY resize). A
// non-focused tile shows its body letterboxed with `transform: scale()` (which the fit and the
// ResizeObserver do not see) under a transparent click-catcher: xterm's mouse maths does not
// survive a transform, so a scaled terminal takes no selection or mouse reports, and a click
// only focuses the tile. The size is the main (first) slot's: the focused tile's, unless tiles
// keep their places, where the focused tile is fitted to its own body instead, so a focus change
// refits only the tile that gains or loses the focus.
//
// Tiles in place (Settings → Layout; `onSwap` set): a header drag onto another tile swaps the two
// (app/use-swap-drag.ts). The dragged tile follows the pointer and the one under it is marked.
//
// Other windows (`windowDrag`, app/use-tile-move.ts): a header dragged out of the window and
// released over another one moves the tile there, in any view (a maximized tile too); a right click
// on a header opens its "Move to Window" menu (`onHeadMenu`).
//
// Window controls: every tile's header has Minimize, Maximize (Restore on the tile shown alone in
// monocle) and Close. A minimized tile is out of the layout, so it parks like an overflow one (a
// web tile's page stays loaded). A double click on the header (not on its controls or a web
// tile's address field) does what the workspace says the OS title-bar double click does.
//
// Activity (lib/workspace/activity.ts): an unfocused tile wears its one activity state as
// `data-activity` (output, busy, attention, failed, done, none), which styles.css draws on the
// header and the border. Its title is the program's own (OSC 0 / 2) when Settings → Tiles says so.
//
// The free-form view (`freeform` set; lib/workspace/freeform.ts): the tiles' rects are the user's,
// stacked in the workspace's z-order. A drag on a header (not on its controls or the address
// field) moves a tile and the grips on its edges and corners resize it (app/use-freeform-drag.ts:
// no transition while the pointer moves). Maximize fills the whole area with the tile (MDI
// maximize), the others behind it; a maximized tile does not drag. A web tile hears when another
// tile covers it from above (`setOccluded`, for a native engine that draws above HTML).
//
// With the native web engine (whose views draw above all HTML) a tile that is being dragged,
// entering, leaving or sliding to a new place counts as an open overlay (`useHtmlOverlay`): every
// web view shows its snapshot while tiles move, so no tile passes under a page.

import { type ReactNode, useEffect, useRef, useState } from "denext";
import {
  type AgentToolbarHooks,
  AgentWorkspaceToolbar,
  type TerminalToolbarHooks,
  TerminalWorkspaceToolbar,
  TileToolbarPortal,
} from "./tile-toolbar.tsx";
import { type LayoutTile, rankScale, type Rect } from "../lib/layout/mod.ts";
import { TerminalShaderCanvas } from "./terminal-shader-canvas.tsx";
import { KittyGraphicsOverlay } from "./kitty-graphics-overlay.tsx";
import type { KittyPlacement } from "../lib/kitty-graphics.ts";
import type { GlslShaderConfig } from "../lib/terminal-shaders.ts";
import type { TerminalProgress } from "../lib/terminal-protocols.ts";
import type { BgImageFit } from "../lib/terminal-ux.ts";
import {
  ratioFromPointer,
  type SplitGutter,
} from "../lib/layout/split-tree.ts";
import { EDGES } from "../lib/workspace/freeform.ts";
import {
  type FreeformTiles,
  type StartDrag,
  useFreeformDrag,
} from "./use-freeform-drag.ts";
import { letterbox, type Size, tileBodySize } from "../lib/layout/scale.ts";
import { type SwapDrag, useSwapDrag } from "./use-swap-drag.ts";
import type { WindowDrag } from "./use-tile-move.ts";
import type { TerminalManager } from "../lib/terminal-manager.ts";
import type { TileInfo } from "../lib/hub/protocol.ts";
import { formatAge } from "../lib/workspace/format.ts";
import type { TerminalEntry } from "../lib/workspace/store.ts";
import {
  type ActivityState,
  displayTitle,
  type TileTitle,
} from "../lib/workspace/activity.ts";
import { isTintId } from "../lib/workspace/themes.ts";
import { useWebTile, WebBody, type WebTileHooks } from "./web-tile.tsx";
import { WebChrome, WorkspaceBrowserToolbar } from "./web-chrome.tsx";
import { isActualSize } from "../lib/workspace/tile-zoom.ts";
import { zoomLabel } from "../lib/web/zoom.ts";
import { useHtmlOverlay, useTileMotion } from "./use-html-overlay.ts";
import { AgentBody, AgentHead, type AgentTileHooks } from "./agent-tile.tsx";
import { ScmBody, type ScmTileHooks } from "./scm-tile.tsx";
import { RmdBody, type RmdTileHooks } from "./rmd-tile.tsx";
import { VncBody, type VncTileHooks } from "./vnc-tile.tsx";
import { RdpBody, type RdpTileHooks } from "./rdp-tile.tsx";
import { FleetBody, type FleetTileHooks } from "./fleet-tile.tsx";
import { SwarmTileBody, type SwarmTileHooks } from "./companion/swarm-tile.tsx";
import { DenextBody, type DenextTileHooks } from "./denext-tile.tsx";
import {
  TestRunnerBody,
  type TestRunnerTileHooks,
} from "./test-runner-tile.tsx";
import { ApiClientBody } from "./api-client-tile.tsx";
import type { ApiClientBackend } from "../lib/api-client/demo.ts";
import type { ApiClientTile } from "../lib/api-client/store.ts";
import { DbTileBody } from "./db-tile.tsx";
import type { DbBackend } from "../lib/db/demo.ts";
import type { DbTile } from "../lib/db/format.ts";
import {
  ContainersBody,
  type ContainersTileHooks,
} from "./containers-tile.tsx";
import { JupyterTileBody, type JupyterTileHooks } from "./jupyter-tile.tsx";
import {
  PlaygroundTileBody,
  type PlaygroundTileHooks,
} from "./playground-tile.tsx";
import { DebugTileBody, type DebugTileHooks } from "./debug-tile.tsx";
import { EditorTileBody } from "./editor-tile.tsx";
import type { EditorBackend } from "../lib/editor/demo.ts";
import type { EditorTile } from "../lib/editor/types.ts";
import type { EditorAiSettings } from "../lib/editor/ai-edit.ts";
import { HARNESS_COLORS } from "../lib/agent/avatar.ts";
import { shouldTransferFocusOnRelease } from "../lib/workspace/defer-focus.ts";
import { agentHarness } from "../lib/agent/tile.ts";

/** The workspace's additions to a tile (SSH tiles, agent badges). */
interface TileExtras {
  /** The tile files are being dragged over. */
  dropTargetId?: string | null;
  /** The agent hub's entry for a tile (the badge is drawn when it has a harness). */
  agentOf?(id: string): TileInfo | undefined;
  renderHeadActions?(entry: TerminalEntry): ReactNode;
  /** Drawn first in the header (the broadcast checkbox). */
  renderHeadLead?(entry: TerminalEntry): ReactNode;
  renderOverlay?(entry: TerminalEntry, focused: boolean): ReactNode;
  /** The tiles typing is broadcast to (marked loudly; empty when broadcast is off). */
  broadcastIds?: ReadonlySet<string>;
  /** What web tiles (an entry with `web`) drive their page through (app/web-tile.tsx). */
  web?: WebTileHooks;
  /** Shared workspace-level contextual toolbar container above the tile stage. */
  toolbarHost?: HTMLElement | null;
  /** The focused visible tile id currently driving the workspace contextual toolbar. */
  activeToolbarTileId?: string | null;
  /** Callbacks for Terminal & SSH contextual workspace toolbars. */
  terminalToolbar?: TerminalToolbarHooks;
  /** Callbacks for Coding Agent contextual workspace toolbars. */
  agentToolbar?: AgentToolbarHooks;
  /** What agent tiles (an entry with `chat`) are drawn with (app/agent-tile.tsx). */
  agent?: AgentTileHooks;
  /** What Source Control tiles (an entry with `scm`) are drawn with (app/scm-tile.tsx). */
  scm?: ScmTileHooks;
  /** What built-in ReachMyDevice tiles (an entry with `rmd`) are drawn with (app/rmd-tile.tsx). */
  rmd?: RmdTileHooks;
  /** What built-in VNC tiles (an entry with `vnc`) are drawn with (app/vnc-tile.tsx). */
  vnc?: VncTileHooks;
  /** What built-in Windows RDP tiles (an entry with `rdp`) are drawn with (app/rdp-tile.tsx). */
  rdp?: RdpTileHooks;
  /** What built-in Fleet tiles (an entry with `fleet`) are drawn with (app/fleet-tile.tsx). */
  fleet?: FleetTileHooks;
  /** What built-in Companion Swarm tiles (an entry with `swarm`) are drawn with (app/companion/swarm-tile.tsx). */
  swarm?: SwarmTileHooks;
  /** What built-in Editor tiles (an entry with `editor`) are drawn with (app/editor-tile.tsx). */
  editor?: {
    backend: EditorBackend;
    editorAi?: EditorAiSettings;
    onUpdateEditorAi?(patch: Partial<EditorAiSettings>): void;
    onOpenAiSettings?(): void;
    onChange(id: string, patch: Partial<EditorTile>): void;
    onQuoteToAgent?(quote: string): void;
    onRevealPath?(path: string): void;
    onOpenExternal?(url: string): void;
    onSaveText?(
      text: string,
      suggestedName: string,
      type: string,
    ): Promise<{ name: string; path?: string } | null>;
    onReconnectRemoteHost?(host: string): Promise<void>;
  };
  /** What built-in Denext IDE tiles (an entry with `denext`) are drawn with (app/denext-tile.tsx). */
  denext?: DenextTileHooks;
  /** What built-in Test Runner tiles (an entry with `tests`) are drawn with (app/test-runner-tile.tsx). */
  tests?: TestRunnerTileHooks;
  /** What built-in API Client tiles (an entry with `api`) are drawn with (app/api-client-tile.tsx). */
  api?: {
    backend: ApiClientBackend;
    onChange?(id: string, patch: Partial<ApiClientTile>): void;
  };
  /** What built-in Database Explorer tiles (an entry with `db`) are drawn with (app/db-tile.tsx). */
  db?: {
    backend: DbBackend;
    onChange?(id: string, patch: Partial<DbTile>): void;
  };
  /** What built-in Containers & Ports tiles (an entry with `containers`) are drawn with (app/containers-tile.tsx). */
  containers?: ContainersTileHooks;
  /** What built-in Jupyter tiles (an entry with `jupyter`) are drawn with (app/jupyter-tile.tsx). */
  jupyter?: JupyterTileHooks;
  /** What built-in Playground tiles (an entry with `playground`) are drawn with (app/playground-tile.tsx). */
  playground?: PlaygroundTileHooks;
  /** What built-in DAP Debugger tiles (an entry with `debug`) are drawn with (app/debug-tile.tsx). */
  debug?: DebugTileHooks;
  /** The free-form view (absent: the tiled view). */
  freeform?: FreeformTiles;
  /** A header dragged out of the window may move its tile to another window. */
  windowDrag?: WindowDrag;
  /** A right click on tile `id`'s header, at (`x`, `y`): its menu. */
  onHeadMenu?(id: string, x: number, y: number): void;
  /** A right click inside terminal tile `id`'s body, at (`x`, `y`): its selection-aware context menu. */
  onTerminalContextMenu?(id: string, x: number, y: number): void;
  /**
   * The zoom a terminal or agent tile shows (lib/workspace/tile-zoom.ts; absent: 100%). A web
   * tile's page zoom is its own (the zoom pill in its address field).
   */
  zoomOf?(entry: TerminalEntry): number;
  /** The zoom indicator was clicked: tile `id` back to 100%. */
  onZoomReset?(id: string): void;
}

export interface TileClusterProps extends TileExtras {
  manager: TerminalManager;
  terminals: TerminalEntry[];
  /** Each tile's activity state (missing: none). */
  activity: ReadonlyMap<string, ActivityState>;
  /** Each tile's OSC 9;4 progress bar state (missing: none). */
  progress?: ReadonlyMap<string, TerminalProgress>;
  /** Each tile's z-indexed / animated Kitty graphics placements. */
  kittyPlacements?: ReadonlyMap<string, readonly KittyPlacement[]>;
  /** WebGL GLSL post-processing shader configuration for the focused terminal tile. */
  glslShader?: GlslShaderConfig;
  /** Active theme accent hex color for GLSL shader uniforms. */
  accentHex?: string;
  /** Optional terminal background image layer. */
  bgImage?: { url: string; opacity: number; fit: BgImageFit };
  /** Settings → Tiles → Tile title. */
  tileTitle: TileTitle;
  tiles: LayoutTile[];
  focusedId: string | null;
  decay: number;
  now: number;
  reducedMotion: boolean;
  /** Show inactive tiles scaled down at the main tile's size instead of resizing them. */
  scaleInactive: boolean;
  /** A tile header's height (px, the interface size's `--tile-head-h`). */
  headH: number;
  /** Tiles keep their places: a header drag onto another tile swaps the two (absent: no swap). */
  onSwap?: (a: string, b: string) => void;
  onFocus(id: string): void;
  onClose(id: string): void;
  /** Currently maximized tile ids (monocle, or per-tile free-form maximize): each offers Restore. */
  maximizedIds: ReadonlySet<string>;
  onMinimize(id: string): void;
  onMaximize(id: string): void;
  onRestore(id: string): void;
  /** A double click on a header's empty part (the OS title-bar double-click action). */
  onHeadDoubleClick(id: string): void;
  /** Draggable resize gutters between tiled/split panes. */
  gutters?: readonly SplitGutter[];
  onGutterResize?(id: string, ratio: number): void;
  onGutterReset?(id: string): void;
}

/** Whether a tile currently requires an HTML overlay so native web views show their snapshot. */
export function tileNeedsHtmlOverlay(opts: {
  nativeWeb: boolean;
  sliding: boolean;
  freeformDragging: boolean;
  swapDragging: boolean;
  phase: Phase;
  /** Behind another tile in Free-form z-order: its animations never cross above foreground views. */
  occluded?: boolean;
  /** Preloading background web tab: mounts silently behind the focused tile without occluding it. */
  backgroundPending?: boolean;
}): boolean {
  if (!opts.nativeWeb) return false;
  if (opts.freeformDragging || opts.swapDragging) return true;
  if (opts.occluded || opts.backgroundPending) return false;
  return opts.sliding || opts.phase === "entering" ||
    opts.phase === "leaving";
}

/**
 * Start a split-gutter resize drag filtered to `pointerId`, with automatic cleanup on `pointerup`,
 * `pointercancel`, `blur`, `lostpointercapture`, or explicit teardown (unmount).
 */
export function startSplitGutterDrag(opts: {
  gutter: SplitGutter;
  pointerId: number;
  origin: { left: number; top: number };
  element: Pick<EventTarget, "addEventListener" | "removeEventListener"> & {
    setPointerCapture?(pointerId: number): void;
    releasePointerCapture?(pointerId: number): void;
  };
  winTarget?: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  onResize: (id: string, ratio: number) => void;
  onEnd: () => void;
}): () => void {
  const winTarget = opts.winTarget ?? globalThis;
  const { gutter, pointerId, origin, element } = opts;
  let ended = false;

  try {
    element.setPointerCapture?.(pointerId);
  } catch { /* ignore */ }

  const onMove = (e: Event) => {
    const ev = e as PointerEvent;
    if (ended || ev.pointerId !== pointerId) return;
    const pos = gutter.axis === "horizontal"
      ? ev.clientX - origin.left
      : ev.clientY - origin.top;
    opts.onResize(gutter.id, ratioFromPointer(gutter, pos));
  };

  const stop = () => {
    if (ended) return;
    ended = true;
    winTarget.removeEventListener("pointermove", onMove, true);
    winTarget.removeEventListener("pointerup", onPointerEnd, true);
    winTarget.removeEventListener("pointercancel", onPointerEnd, true);
    winTarget.removeEventListener("blur", onBlur);
    element.removeEventListener("lostpointercapture", onLostCapture);
    try {
      element.releasePointerCapture?.(pointerId);
    } catch { /* ignore */ }
    opts.onEnd();
  };

  const onPointerEnd = (e: Event) => {
    const ev = e as PointerEvent;
    if (ev.pointerId !== pointerId) return;
    stop();
  };

  const onBlur = () => stop();

  const onLostCapture = (e: Event) => {
    const ev = e as PointerEvent;
    if (ev.pointerId !== pointerId) return;
    stop();
  };

  winTarget.addEventListener("pointermove", onMove, true);
  winTarget.addEventListener("pointerup", onPointerEnd, true);
  winTarget.addEventListener("pointercancel", onPointerEnd, true);
  winTarget.addEventListener("blur", onBlur);
  element.addEventListener("lostpointercapture", onLostCapture);

  return stop;
}

/** Interactive drag-to-resize split gutters rendered over tile gaps. */
function SplitGutters(props: {
  gutters: readonly SplitGutter[];
  nativeWeb: boolean;
  onResize(id: string, ratio: number): void;
  onReset?(id: string): void;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const stopDragRef = useRef<(() => void) | null>(null);
  const onResizeRef = useRef(props.onResize);
  onResizeRef.current = props.onResize;

  // Native web views draw above HTML: while dragging a gutter they must show snapshots.
  useHtmlOverlay(props.nativeWeb && activeId !== null);

  useEffect(() => () => {
    stopDragRef.current?.();
  }, []);

  return (
    <>
      {props.gutters.map((g) => (
        <div
          key={g.id}
          class={`split-gutter is-${g.axis}${
            activeId === g.id ? " is-dragging" : ""
          }`}
          data-testid="split-gutter"
          data-gutter-id={g.id}
          data-axis={g.axis}
          role="separator"
          aria-orientation={g.axis === "horizontal" ? "vertical" : "horizontal"}
          title="Drag to resize split · Double-click to reset"
          style={{
            left: `${g.x}px`,
            top: `${g.y}px`,
            width: `${g.w}px`,
            height: `${g.h}px`,
          }}
          onDoubleClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            props.onReset?.(g.id);
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            const el = e.currentTarget as HTMLElement;
            const host = el.parentElement;
            if (!host) return;
            const origin = host.getBoundingClientRect();
            stopDragRef.current?.();
            setActiveId(g.id);
            const stop = startSplitGutterDrag({
              gutter: g,
              pointerId: (e as unknown as PointerEvent).pointerId,
              origin,
              element: el,
              onResize: (id, ratio) => onResizeRef.current(id, ratio),
              onEnd: () => {
                if (stopDragRef.current === stop) stopDragRef.current = null;
                setActiveId(null);
              },
            });
            stopDragRef.current = stop;
          }}
        />
      ))}
    </>
  );
}

export function TileCluster(props: TileClusterProps) {
  const byId = new Map(props.tiles.map((t) => [t.id, t]));
  // The tiles are in slot order: the first is the main one (the focused one, unless tiles keep
  // their places).
  const mainRect = props.tiles[0]?.rect;
  const full = props.scaleInactive && mainRect
    ? tileBodySize(mainRect, props.headH)
    : null;
  const swap = useSwapDrag({
    tiles: props.tiles,
    onSwap: props.onSwap,
    cross: props.windowDrag,
  });
  return (
    <div class="tiles" data-testid="tiles">
      {props.terminals.map((entry) => (
        <TerminalTile
          key={entry.id}
          entry={entry}
          activity={props.activity.get(entry.id) ?? "none"}
          progress={props.progress?.get(entry.id)}
          kittyPlacements={props.kittyPlacements?.get(entry.id)}
          glslShader={props.glslShader}
          accentHex={props.accentHex}
          bgImage={props.bgImage}
          title={displayTitle(entry, props.tileTitle)}
          tile={byId.get(entry.id)}
          focused={entry.id === props.focusedId}
          manager={props.manager}
          decay={props.decay}
          now={props.now}
          reducedMotion={props.reducedMotion}
          full={full}
          headH={props.headH}
          onFocus={props.onFocus}
          onClose={props.onClose}
          maximized={props.maximizedIds.has(entry.id)}
          onMinimize={props.onMinimize}
          onMaximize={props.onMaximize}
          onRestore={props.onRestore}
          onHeadDoubleClick={props.onHeadDoubleClick}
          dropTargetId={props.dropTargetId}
          agentOf={props.agentOf}
          renderHeadActions={props.renderHeadActions}
          renderHeadLead={props.renderHeadLead}
          renderOverlay={props.renderOverlay}
          broadcastIds={props.broadcastIds}
          web={props.web}
          toolbarHost={props.toolbarHost}
          activeToolbarTileId={props.activeToolbarTileId}
          terminalToolbar={props.terminalToolbar}
          agentToolbar={props.agentToolbar}
          agent={props.agent}
          scm={props.scm}
          rmd={props.rmd}
          vnc={props.vnc}
          rdp={props.rdp}
          fleet={props.fleet}
          swarm={props.swarm}
          editor={props.editor}
          denext={props.denext}
          tests={props.tests}
          api={props.api}
          db={props.db}
          containers={props.containers}
          jupyter={props.jupyter}
          playground={props.playground}
          debug={props.debug}
          freeform={props.freeform}
          windowDrag={props.windowDrag}
          onHeadMenu={props.onHeadMenu}
          onTerminalContextMenu={props.onTerminalContextMenu}
          zoomOf={props.zoomOf}
          onZoomReset={props.onZoomReset}
          swapDrag={swap.drag}
          onSwapStart={props.onSwap || props.windowDrag
            ? swap.start
            : undefined}
        />
      ))}
      {props.gutters && props.gutters.length > 0 && props.onGutterResize && (
        <SplitGutters
          gutters={props.gutters}
          nativeWeb={props.web?.engine?.capabilities.drawsAboveHtml === true}
          onResize={props.onGutterResize}
          onReset={props.onGutterReset}
        />
      )}
    </div>
  );
}

type Phase = "parked" | "entering" | "shown" | "leaving";

/** How long the leave animation takes (matches `--tile-ms` in styles.css). */
const LEAVE_MS = 260;

interface TerminalTileProps extends TileExtras {
  entry: TerminalEntry;
  activity: ActivityState;
  progress?: TerminalProgress;
  kittyPlacements?: readonly KittyPlacement[];
  glslShader?: GlslShaderConfig;
  accentHex?: string;
  bgImage?: { url: string; opacity: number; fit: BgImageFit };
  /** What the header shows (the program's title or the process's). */
  title: string;
  tile: LayoutTile | undefined;
  focused: boolean;
  manager: TerminalManager;
  decay: number;
  now: number;
  reducedMotion: boolean;
  /** Scale mode: the focused tile's body size, which every body is laid out at; else `null`. */
  full: Size | null;
  /** A tile header's height (px). */
  headH: number;
  onFocus(id: string): void;
  onClose(id: string): void;
  /** Shown alone in monocle: the toggle reads Restore. */
  maximized: boolean;
  onMinimize(id: string): void;
  onMaximize(id: string): void;
  onRestore(id: string): void;
  onHeadDoubleClick(id: string): void;
  /** The swap drag under way, if any (tiles in place). */
  swapDrag: SwapDrag | null;
  /** A header press that may start a swap drag (absent: tiles do not swap). */
  onSwapStart?: (e: PointerEvent, id: string, head: HTMLElement) => void;
}

/**
 * Scale mode: the body at the full size, letterboxed into the tile's own body; the focused tile's
 * body is its own size (the full size when it is in the main slot).
 */
function scaledBodyStyle(
  full: Size,
  rect: Rect,
  focused: boolean,
  headH: number,
) {
  const fit = focused ? null : letterbox(tileBodySize(rect, headH), full);
  const size = focused ? tileBodySize(rect, headH) : full;
  return {
    width: `${size.w}px`,
    height: `${size.h}px`,
    transform: fit
      ? `translate(${fit.x}px, ${fit.y}px) scale(${fit.scale})`
      : "none",
  };
}

function TerminalTile(props: TerminalTileProps) {
  const { entry, tile, manager, focused } = props;
  const id = entry.id;
  const visible = tile !== undefined;
  const [phase, setPhase] = useState<Phase>("parked");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const headRef = useRef<HTMLElement | null>(null);
  const attachedRef = useRef(false);
  const cancelPendingFocusRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelPendingFocusRef.current?.(), []);
  useEffect(() => {
    if (focused) {
      cancelPendingFocusRef.current?.();
      cancelPendingFocusRef.current = null;
    }
  }, [focused]);
  const lastRectRef = useRef<Rect>({ x: 0, y: 0, w: 0, h: 0 });
  const lastRankRef = useRef(0);
  if (tile) {
    lastRectRef.current = tile.rect;
    lastRankRef.current = tile.rank;
  }
  const rank = lastRankRef.current;
  const ff = props.freeform;
  const drag = useFreeformDrag({
    id,
    rect: lastRectRef.current,
    ff,
    enabled: visible && !props.maximized,
    fit: (tid) => manager.fitNow(tid),
    cross: props.windowDrag,
  });
  const rect = drag.live ?? lastRectRef.current;
  const swapDrag = props.swapDrag;
  const lifted = swapDrag?.id === id ? swapDrag : null;
  const isOccluded = ff?.occluded.has(id) ?? false;
  const isBackgroundPending = entry.webBackgroundPending === true;
  // A web tile: its toolbar and its page instead of a terminal (the manager never knows its id,
  // so the manager calls below do nothing for it).
  const web = useWebTile(
    entry,
    focused,
    phase !== "parked",
    props.web,
    props.onFocus,
    {
      occluded: isOccluded,
      z: ff ? ff.z.get(id) ?? 1 : 100 - rank,
      key: `${rect.x},${rect.y},${rect.w},${rect.h},${phase}`,
    },
  );
  // Native web views draw above all HTML: while a visible foreground tile moves they show their
  // snapshots. Background/occluded tiles behind another tile never pass over foreground views, so
  // they must not trigger a global HTML overlay (which would snapshot/hide active video playback).
  const nativeWeb = props.web?.engine?.capabilities.drawsAboveHtml === true;
  const skipMotionOverlay = isOccluded || isBackgroundPending;
  const sliding = useTileMotion(rootRef, nativeWeb && !skipMotionOverlay);
  useHtmlOverlay(
    tileNeedsHtmlOverlay({
      nativeWeb,
      sliding,
      freeformDragging: drag.live !== null,
      swapDragging: lifted !== null,
      phase,
      occluded: isOccluded,
      backgroundPending: isBackgroundPending,
    }),
  );

  // Phase machine driven by visibility.
  useEffect(() => {
    if (visible) {
      if (phase === "shown") return;
      if (phase === "leaving" || props.reducedMotion || skipMotionOverlay) {
        setPhase("shown");
        return;
      }
      if (phase === "parked") {
        setPhase("entering");
        return;
      }
      // entering → shown on the next frames, after the entering styles have been committed.
      rootRef.current?.getBoundingClientRect();
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => setPhase("shown"));
      });
      return () => {
        cancelAnimationFrame(raf1);
        cancelAnimationFrame(raf2);
      };
    }
    if (phase === "parked") return;
    if (phase === "leaving") {
      const t = setTimeout(
        () => setPhase("parked"),
        props.reducedMotion || skipMotionOverlay ? 0 : LEAVE_MS,
      );
      return () => clearTimeout(t);
    }
    setPhase(props.reducedMotion || skipMotionOverlay ? "parked" : "leaving");
  }, [visible, phase, props.reducedMotion, skipMotionOverlay]);

  // A focus request made while the tile was parked (display:none) lands once it is displayed.
  useEffect(() => {
    if (phase !== "parked") manager.focusPending(id);
  }, [manager, id, phase]);

  // Open the terminal into its host the first time the tile has a real size; tell the manager
  // when it is hidden so it never fits a 0×0 box.
  useEffect(() => {
    manager.setHidden(id, !visible);
    if (visible && !attachedRef.current && hostRef.current) {
      attachedRef.current = true;
      manager.attach(id, hostRef.current);
    }
  }, [manager, id, visible]);

  // Fit when the host's size settles (debounced in the manager) and when the transition ends.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ro = new ResizeObserver(() => manager.scheduleFit(id));
    ro.observe(host);
    return () => ro.disconnect();
  }, [manager, id]);

  const dim = focused ? 1 : 0.62 + 0.38 * rankScale(rank, props.decay);
  const scale = phase === "entering" ? 0.96 : phase === "leaving" ? 0.94 : 1;
  const style = {
    transform: `translate(${rect.x + (lifted?.dx ?? 0)}px, ${
      rect.y + (lifted?.dy ?? 0)
    }px)${scale !== 1 ? ` scale(${scale})` : ""}`,
    width: `${rect.w}px`,
    height: `${rect.h}px`,
    zIndex: String(ff ? ff.z.get(id) ?? 1 : lifted ? 200 : 100 - rank),
    "--rank-dim": String(dim),
  };

  // An agent tile: its chat instead of a terminal (the manager never knows its id either).
  const agent = entry.chat ? props.agent : undefined;
  // A Source Control tile: its panel (no terminal either).
  const scm = entry.scm ? props.scm : undefined;
  // A built-in ReachMyDevice remote desktop tile (no terminal either).
  const rmd = entry.rmd && props.rmd
    ? { tile: entry.rmd, hooks: props.rmd }
    : undefined;
  // A built-in VNC (RFB 3.8) remote desktop tile (no terminal either).
  const vnc = entry.vnc && props.vnc
    ? { tile: entry.vnc, hooks: props.vnc }
    : undefined;
  // A built-in Windows Remote Desktop (RDP) tile (no terminal either).
  const rdp = entry.rdp && props.rdp
    ? { tile: entry.rdp, hooks: props.rdp }
    : undefined;
  // A built-in Fleet CI & runner pool dashboard tile (no terminal either).
  const fleet = entry.fleet && props.fleet
    ? { tile: entry.fleet, hooks: props.fleet }
    : undefined;
  // A built-in Companion Swarm Command Center tile (no terminal either).
  const swarm = entry.swarm && props.swarm ? { hooks: props.swarm } : undefined;
  // A built-in VS Code-style editor tile (no terminal either).
  const editor = entry.editor && props.editor
    ? { tile: entry.editor, hooks: props.editor }
    : undefined;
  // A built-in Denext IDE workbench tile (no terminal either).
  const denext = entry.denext && props.denext
    ? { tile: entry.denext, hooks: props.denext }
    : undefined;
  // A built-in Test Runner & Coverage tile (no terminal either).
  const tests = entry.tests && props.tests
    ? { tile: entry.tests, hooks: props.tests }
    : undefined;
  const api = entry.api && props.api
    ? {
      tile: entry.api,
      backend: props.api.backend,
      onChange: props.api.onChange,
    }
    : undefined;
  const db = entry.db && props.db
    ? {
      tile: entry.db,
      backend: props.db.backend,
      onChange: props.db.onChange,
    }
    : undefined;
  const containers = entry.containers && props.containers
    ? { tile: entry.containers, hooks: props.containers }
    : undefined;
  const jupyter = entry.jupyter && props.jupyter
    ? { tile: entry.jupyter, hooks: props.jupyter }
    : undefined;
  const playground = entry.playground && props.playground
    ? { tile: entry.playground, hooks: props.playground }
    : undefined;
  const debug = entry.debug && props.debug
    ? { tile: entry.debug, hooks: props.debug }
    : undefined;
  // The tile's zoom: a terminal's font (the terminal manager), or an agent / scm / editor / fleet /
  // swarm tile's content (`--tile-zoom`, styles.css). A web tile's page zooms itself.
  const zoom = web || rmd || vnc || rdp || denext || tests ||
      api || db || containers || jupyter || playground || debug
    ? 1
    : props.zoomOf?.(entry) ?? 1;
  const zoomed = !isActualSize(zoom);
  // The agent tile's backend's brand colour, for its cards.
  const tileStyle = {
    ...style,
    ...(agent ? { "--harness": HARNESS_COLORS[agentHarness(entry.chat)] } : {}),
    ...(zoomed ? { "--tile-zoom": String(zoom) } : {}),
  };
  // A web, agent, scm, rmd, vnc, fleet, swarm, editor, denext, tests, api, containers, jupyter, playground, or debug tile's body is never scaled: it has no terminal to keep at one size.
  const full = web || agent || scm || rmd || vnc || fleet || swarm || editor ||
      denext || tests || api || db || containers || jupyter || playground ||
      debug
    ? null
    : props.full;
  const classes = ["tile", `is-${phase}`];
  if (agent) classes.push("is-agent");
  if (scm) classes.push("is-scm");
  if (rmd) classes.push("is-rmd");
  if (vnc) classes.push("is-vnc");
  if (fleet) classes.push("is-fleet");
  if (swarm) classes.push("is-swarm");
  if (editor) classes.push("is-editor");
  if (denext) classes.push("is-denext");
  if (tests) classes.push("is-tests");
  if (api) classes.push("is-api");
  if (db) classes.push("is-db");
  if (containers) classes.push("is-containers");
  if (jupyter) classes.push("is-jupyter");
  if (playground) classes.push("is-playground");
  if (debug) classes.push("is-debug");
  if (full) classes.push("is-scaled");
  if (focused) classes.push("is-focused");
  if (entry.exited) classes.push("is-exited");
  if (entry.locked) classes.push("is-locked");
  // A sandboxed tile wears the green tint plus a hatched header (SANDBOX_TINT).
  const tint = isTintId(entry.ssh?.tint)
    ? entry.ssh.tint
    : entry.sandbox
    ? SANDBOX_TINT
    : undefined;
  if (entry.ssh) classes.push("is-ssh");
  if (web) classes.push("is-web");
  if (entry.sandbox) classes.push("is-sandbox");
  if (tint) classes.push("has-tint");
  if (props.dropTargetId === id) classes.push("is-drop-target");
  const broadcasting = props.broadcastIds?.has(id) ?? false;
  if (broadcasting) classes.push("is-broadcast");
  if (ff) classes.push("is-freeform");
  if (drag.live) classes.push("is-dragging");
  if (lifted) classes.push("is-swap-dragging");
  if (swapDrag?.over === id) classes.push("is-swap-target");
  const draggable = !!ff && !props.maximized;

  return (
    <div
      ref={rootRef}
      class={classes.join(" ")}
      style={tileStyle}
      data-testid="tile"
      data-part="tile"
      data-id={id}
      data-rank={visible ? rank : ""}
      data-phase={phase}
      data-focused={focused ? "true" : "false"}
      data-exited={entry.exited ? "true" : "false"}
      data-locked={entry.locked ? "true" : undefined}
      data-ssh={entry.ssh ? "true" : undefined}
      data-web={web ? "true" : undefined}
      data-agent-tile={agent ? "true" : undefined}
      data-scm-tile={scm ? "true" : undefined}
      data-sandbox={entry.sandbox ? "true" : undefined}
      data-tint={tint}
      data-broadcast={broadcasting ? "true" : undefined}
      data-activity={props.activity}
      data-maximized={props.maximized ? "true" : undefined}
      data-zoom={zoomed ? String(zoom) : undefined}
      onTransitionEnd={(e) => {
        // denext's TransitionEvent type has no `propertyName`; the native event does.
        const native = e as unknown as globalThis.TransitionEvent;
        if (native.target !== rootRef.current) return;
        const prop = native.propertyName;
        if (
          prop === "width" || prop === "height" || prop === "transform"
        ) manager.fitNow(id);
      }}
      onPointerDownCapture={(e: {
        target: EventTarget | null;
        button?: number;
        clientX?: number;
        clientY?: number;
      }) => {
        // Wait for mouse-up before focusing an unfocused tile so dragging text, links, images,
        // or buttons from an inactive tile into the active tile never flips the layout mid-drag.
        // Header buttons (close, minimize, the web toolbar…) and `data-keep-focus` controls act
        // without changing focus; non-primary presses (right-click menus) never flip the layout.
        if (focused || (e.button !== undefined && e.button !== 0)) return;
        const t = e.target as Element | null;
        if (t?.closest?.(KEEP_FOCUS)) return;
        cancelPendingFocusRef.current?.();
        const startOnHead = Boolean(t?.closest?.(".tile-head"));
        const startX = e.clientX ?? 0;
        const startY = e.clientY ?? 0;
        const cleanup = () => {
          globalThis.removeEventListener("pointerup", onUp, true);
          globalThis.removeEventListener("pointercancel", onCancel, true);
          if (cancelPendingFocusRef.current === cleanup) {
            cancelPendingFocusRef.current = null;
          }
        };
        const onCancel = () => cleanup();
        const onUp = (up: PointerEvent) => {
          cleanup();
          const rect = rootRef.current?.getBoundingClientRect() ?? null;
          const release = { x: up.clientX, y: up.clientY };
          if (!shouldTransferFocusOnRelease(rect, release)) return;
          // In tiled mode, a header drag swaps or moves the tile to another window; let the drag
          // handler own the outcome instead of flipping focus. In free-form mode, dragging a
          // tile's header moves that window and raises/focuses it on release.
          if (
            !ff && startOnHead &&
            Math.hypot(up.clientX - startX, up.clientY - startY) > 6
          ) {
            return;
          }
          props.onFocus(id);
        };
        cancelPendingFocusRef.current = cleanup;
        globalThis.addEventListener("pointerup", onUp, true);
        globalThis.addEventListener("pointercancel", onCancel, true);
      }}
    >
      <div class="tile-inner">
        <header
          class="tile-head"
          data-part="tile-head"
          ref={headRef}
          onPointerDown={(e) => {
            // Free-form: a drag on the header moves the tile (not from its controls). Tiled with
            // tiles in place: it may swap the tile with another.
            const t = e.target as Element | null;
            if (t?.closest?.(DRAG_SKIP)) return;
            const pe = e as unknown as PointerEvent;
            if (draggable) drag.start(pe, null, rootRef.current);
            else if (
              headRef.current &&
              ((!ff && !props.maximized) || props.windowDrag)
            ) {
              // Also a tile that does not swap or move here, to drag it to another window.
              props.onSwapStart?.(pe, id, headRef.current);
            }
          }}
          onContextMenu={(e) => {
            if (!props.onHeadMenu) return;
            const t = e.target as Element | null;
            if (t?.closest?.("input, textarea")) return;
            e.preventDefault();
            const me = e as unknown as MouseEvent;
            props.onHeadMenu(id, me.clientX, me.clientY);
          }}
          onDoubleClick={(e) => {
            // Not on a control (the window buttons, a web tile's toolbar and address field).
            const t = e.target as Element | null;
            if (t?.closest?.(HEAD_CONTROLS)) return;
            props.onHeadDoubleClick(id);
          }}
          // The header is not focusable: without this the mousedown's default action moves
          // keyboard focus to <body> right after pointerdown focused the terminal. A web tile's
          // address field takes the click as any field does.
          onMouseDown={(e) => {
            if (!(e.target as Element | null)?.closest?.("input")) {
              e.preventDefault();
            }
          }}
        >
          {props.renderHeadLead?.(entry)}
          {entry.ssh && (
            <span class="tile-badge" data-testid="tile-ssh-badge">SSH</span>
          )}
          {entry.rmd && (
            <span
              class="tile-badge tile-badge-rmd"
              data-testid="tile-rmd-badge"
            >
              RMD
            </span>
          )}
          {entry.vnc && (
            <span
              class="tile-badge tile-badge-vnc"
              data-testid="tile-vnc-badge"
            >
              VNC
            </span>
          )}
          {entry.rdp && (
            <span
              class="tile-badge tile-badge-rdp"
              data-testid="tile-rdp-badge"
            >
              RDP
            </span>
          )}
          {entry.fleet && (
            <span
              class="tile-badge tile-badge-fleet"
              data-testid="tile-fleet-badge"
            >
              FLEET
            </span>
          )}
          {entry.swarm && (
            <span
              class="tile-badge tile-badge-swarm"
              data-testid="tile-swarm-badge"
            >
              SWARM
            </span>
          )}
          {entry.editor && (
            <span
              class="tile-badge tile-badge-editor"
              data-testid="tile-editor-badge"
            >
              EDIT
            </span>
          )}
          {entry.denext && (
            <span
              class="tile-badge tile-badge-denext"
              data-testid="tile-denext-badge"
            >
              DENEXT
            </span>
          )}
          {entry.tests && (
            <span
              class="tile-badge tile-badge-tests"
              data-testid="tile-tests-badge"
            >
              TESTS
            </span>
          )}
          {entry.api && (
            <span
              class="tile-badge tile-badge-api"
              data-testid="tile-api-badge"
            >
              API
            </span>
          )}
          {entry.db && (
            <span
              class="tile-badge tile-badge-db"
              data-testid="tile-db-badge"
            >
              DB
            </span>
          )}
          {entry.containers && (
            <span
              class="tile-badge tile-badge-containers"
              data-testid="tile-containers-badge"
            >
              PORTS
            </span>
          )}
          {entry.jupyter && (
            <span
              class="tile-badge tile-badge-jupyter"
              data-testid="tile-jupyter-badge"
            >
              JUPYTER
            </span>
          )}
          {entry.playground && (
            <span
              class="tile-badge tile-badge-playground"
              data-testid="tile-playground-badge"
            >
              PLAYGROUND
            </span>
          )}
          {entry.debug && (
            <span
              class="tile-badge tile-badge-debug"
              data-testid="tile-debug-badge"
            >
              DEBUG
            </span>
          )}
          {entry.sandbox && (
            <span
              class="tile-badge"
              data-testid="tile-sandbox-badge"
              title="Runs in the window's shared Docker sandbox"
            >
              SANDBOX
            </span>
          )}
          {entry.locked && (
            <span
              class="tile-badge tile-badge-locked"
              data-testid="tile-locked-badge"
              title="Pane locked (read-only) — keyboard, paste & broadcast input blocked"
            >
              🔒
            </span>
          )}
          <AgentBadge tile={props.agentOf?.(id)} />
          <span
            class="tile-title"
            data-part="tile-title"
            data-testid="tile-title"
            title={props.title}
          >
            {props.title}
          </span>
          {agent && <AgentHead entry={entry} hooks={agent} />}
          <span class="tile-meta" data-part="tile-meta">
            {props.renderHeadActions?.(entry)}
            {props.agentOf?.(id)?.resumed && (
              <span
                class="tile-resumed"
                data-testid="tile-resumed"
                title="Its agent was resumed after a restart (Settings → Tiles → Resume agents after restart)"
              >
                resumed
              </span>
            )}
            {entry.exited && (
              <span class="tile-exited">
                exited{entry.exitCode ? ` ${entry.exitCode}` : ""}
              </span>
            )}
            {!focused && (
              <span class="tile-age">
                {formatAge(props.now, entry.lastUsedAt)}
              </span>
            )}
            {!focused && (
              <span class="tile-rank" aria-label={`recency rank ${rank}`}>
                {rank}
              </span>
            )}
            {zoomed && (
              <button
                type="button"
                class="tile-zoom"
                data-part="tile-zoom"
                data-testid="tile-zoom"
                data-keep-focus
                aria-label={`Zoom ${zoomLabel(zoom)}: actual size`}
                title="Zoom: click for actual size"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onZoomReset?.(id);
                }}
              >
                {zoomLabel(zoom)}
              </button>
            )}
            {
              /* The window buttons: one group, so the frame options (lib/skins/settings.ts) can
                put it on either side of the header and order the buttons inside it. */
            }
            <span class="tile-buttons" data-part="tile-buttons">
              <WindowControls
                maximized={props.maximized}
                what={web ? "web tile" : scm ? "Source Control" : "terminal"}
                onMinimize={() => props.onMinimize(id)}
                onMaximize={() => props.onMaximize(id)}
                onRestore={() => props.onRestore(id)}
              />
              <button
                type="button"
                class="tile-close"
                data-testid="tile-close"
                data-part="tile-button"
                data-button="close"
                // Not focused first (the tile's capture-phase pointerdown): focusing an unfocused
                // tile moves it to the top slot, so the click would land on whatever is there now.
                data-keep-focus
                aria-label={web
                  ? "Close web tile"
                  : agent
                  ? "Close agent"
                  : scm
                  ? "Close Source Control"
                  : "Close terminal"}
                title="Close"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onClose(id);
                }}
              >
                ×
              </button>
            </span>
          </span>
          {props.progress && props.progress.state !== "clear" && (
            <span
              class={`tile-progress is-${props.progress.state}`}
              data-testid="tile-progress"
              data-state={props.progress.state}
              role="progressbar"
              aria-valuenow={props.progress.state === "indeterminate"
                ? undefined
                : props.progress.percent}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span
                class="tile-progress-fill"
                style={props.progress.state === "indeterminate"
                  ? undefined
                  : { width: `${props.progress.percent}%` }}
              />
            </span>
          )}
        </header>
        {(() => {
          const toolbarActive = id === props.activeToolbarTileId;
          const toolbarHost = props.toolbarHost;
          if (web) {
            return (
              <>
                <TileToolbarPortal host={toolbarHost} active={toolbarActive}>
                  <WorkspaceBrowserToolbar view={web} />
                </TileToolbarPortal>
                <WebChrome view={web} />
                <WebBody view={web} />
              </>
            );
          }
          if (agent) {
            return (
              <>
                {props.agentToolbar && (
                  <TileToolbarPortal host={toolbarHost} active={toolbarActive}>
                    <AgentWorkspaceToolbar
                      entry={entry}
                      hooks={props.agentToolbar}
                    />
                  </TileToolbarPortal>
                )}
                <AgentBody
                  entry={entry}
                  hooks={agent}
                  focused={focused}
                  maximized={props.maximized}
                  onMaximize={() => props.onMaximize(id)}
                  onRestore={() => props.onRestore(id)}
                />
              </>
            );
          }
          if (scm) {
            return (
              <ScmBody
                entry={entry}
                hooks={scm}
                focused={focused}
                toolbarHost={toolbarHost}
                toolbarActive={toolbarActive}
              />
            );
          }
          if (rmd) {
            return (
              <RmdBody
                tile={rmd.tile}
                hooks={rmd.hooks}
                focused={focused}
                toolbarHost={toolbarHost}
                toolbarActive={toolbarActive}
              />
            );
          }
          if (vnc) {
            return (
              <VncBody
                tile={vnc.tile}
                hooks={vnc.hooks}
                focused={focused}
                toolbarHost={toolbarHost}
                toolbarActive={toolbarActive}
              />
            );
          }
          if (rdp) {
            return (
              <RdpBody
                tile={rdp.tile}
                hooks={rdp.hooks}
                focused={focused}
                toolbarHost={toolbarHost}
                toolbarActive={toolbarActive}
              />
            );
          }
          if (fleet) {
            return (
              <FleetBody
                tile={fleet.tile}
                hooks={fleet.hooks}
                zoom={zoom}
                toolbarHost={toolbarHost}
                toolbarActive={toolbarActive}
              />
            );
          }
          if (swarm) {
            return (
              <SwarmTileBody
                tileId={id}
                zoom={zoom}
                hooks={swarm.hooks}
              />
            );
          }
          if (editor) {
            return (
              <EditorTileBody
                tileId={id}
                tile={editor.tile}
                backend={editor.hooks.backend}
                {...(editor.hooks.editorAi
                  ? { editorAi: editor.hooks.editorAi }
                  : {})}
                {...(editor.hooks.onUpdateEditorAi
                  ? { onUpdateEditorAi: editor.hooks.onUpdateEditorAi }
                  : {})}
                {...(editor.hooks.onOpenAiSettings
                  ? { onOpenAiSettings: editor.hooks.onOpenAiSettings }
                  : {})}
                {...(props.scm?.client ? { scm: props.scm.client } : {})}
                {...(editor.hooks.onQuoteToAgent
                  ? { onQuoteToAgent: editor.hooks.onQuoteToAgent }
                  : {})}
                {...(editor.hooks.onRevealPath
                  ? { onRevealPath: editor.hooks.onRevealPath }
                  : {})}
                {...(editor.hooks.onOpenExternal
                  ? { onOpenExternal: editor.hooks.onOpenExternal }
                  : {})}
                {...(editor.hooks.onSaveText
                  ? { onSaveText: editor.hooks.onSaveText }
                  : {})}
                {...(editor.hooks.onReconnectRemoteHost
                  ? {
                    onReconnectRemoteHost: editor.hooks.onReconnectRemoteHost,
                  }
                  : {})}
                onTileChange={(patch) => editor.hooks.onChange(id, patch)}
                toolbarHost={toolbarHost}
                toolbarActive={toolbarActive}
              />
            );
          }
          if (denext) {
            return (
              <DenextBody
                id={id}
                tile={denext.tile}
                hooks={denext.hooks}
                toolbarHost={toolbarHost}
                toolbarActive={toolbarActive}
              />
            );
          }
          if (tests) {
            return (
              <TestRunnerBody
                id={id}
                tile={tests.tile}
                hooks={tests.hooks}
                toolbarHost={toolbarHost}
                toolbarActive={toolbarActive}
              />
            );
          }
          if (api) {
            return (
              <ApiClientBody
                tile={api.tile}
                backend={api.backend}
                onTileChange={(patch) => api.onChange?.(id, patch)}
                toolbarHost={toolbarHost}
                toolbarActive={toolbarActive}
              />
            );
          }
          if (db) {
            return (
              <DbTileBody
                tile={db.tile}
                backend={db.backend}
                onTileChange={(patch) => db.onChange?.(id, patch)}
                toolbarHost={toolbarHost}
                toolbarActive={toolbarActive}
              />
            );
          }
          if (containers) {
            return (
              <ContainersBody
                id={id}
                tile={containers.tile}
                hooks={containers.hooks}
                toolbarHost={toolbarHost}
                toolbarActive={toolbarActive}
              />
            );
          }
          if (jupyter) {
            return (
              <JupyterTileBody
                id={id}
                tile={jupyter.tile}
                hooks={jupyter.hooks}
                toolbarHost={toolbarHost}
                toolbarActive={toolbarActive}
              />
            );
          }
          if (playground) {
            return (
              <PlaygroundTileBody
                id={id}
                tile={playground.tile}
                hooks={playground.hooks}
                toolbarHost={toolbarHost}
                toolbarActive={toolbarActive}
              />
            );
          }
          if (debug) {
            return (
              <DebugTileBody
                id={id}
                tile={debug.tile}
                hooks={debug.hooks}
                toolbarHost={toolbarHost}
                toolbarActive={toolbarActive}
              />
            );
          }
          return (
            <>
              {props.terminalToolbar && (
                <TileToolbarPortal host={toolbarHost} active={toolbarActive}>
                  <TerminalWorkspaceToolbar
                    entry={entry}
                    hooks={props.terminalToolbar}
                  />
                </TileToolbarPortal>
              )}
              {props.bgImage && (
                <div
                  class="tile-bg-image"
                  data-testid="tile-bg-image"
                  aria-hidden="true"
                  style={{
                    backgroundImage: `url("${
                      props.bgImage.url.replace(/"/g, "%22")
                    }")`,
                    opacity: String(props.bgImage.opacity),
                    backgroundSize: props.bgImage.fit === "fill"
                      ? "100% 100%"
                      : props.bgImage.fit,
                  }}
                />
              )}
              <div
                class={`tile-body${props.bgImage ? " has-bg-image" : ""}`}
                data-part="tile-body"
                data-testid="tile-body"
                ref={hostRef}
                onContextMenu={(e) => {
                  if (!props.onTerminalContextMenu) return;
                  e.preventDefault();
                  const me = e as unknown as MouseEvent;
                  props.onTerminalContextMenu(id, me.clientX, me.clientY);
                }}
                style={full
                  ? scaledBodyStyle(full, rect, focused, props.headH)
                  : undefined}
              />
              {props.kittyPlacements && props.kittyPlacements.length > 0 && (
                <KittyGraphicsOverlay
                  placements={props.kittyPlacements}
                  cellSize={props.manager.cellSize(id)}
                  reducedMotion={props.reducedMotion}
                />
              )}
              {focused && props.glslShader &&
                props.glslShader.preset !== "off" && (
                <TerminalShaderCanvas
                  config={props.glslShader}
                  accentHex={props.accentHex ?? "#7fd8c2"}
                  reducedMotion={props.reducedMotion}
                  getCursorRect={() => props.manager.cursorPixelRect(id)}
                />
              )}
            </>
          );
        })()}
        {full && (
          // Hidden (CSS) rather than unmounted once focused: the pointerdown that focuses the
          // tile re-renders it, and the mousedown that follows must still land here so its
          // default (moving keyboard focus to <body>, as on the header) can be cancelled.
          <div
            class="tile-catcher"
            data-testid="tile-catcher"
            aria-hidden="true"
            onMouseDown={(e) => e.preventDefault()}
          />
        )}
        {props.renderOverlay?.(entry, focused)}
      </div>
      {draggable && <Grips start={drag.start} />}
    </div>
  );
}

/** What a header press never drags from: its controls, the address field, opt-outs. */
const DRAG_SKIP = "button, input, select, textarea, a, [data-keep-focus]";

/** A free-form tile's resize grips: its four edges and four corners. */
function Grips(props: { start: StartDrag }) {
  return (
    <>
      {EDGES.map((edge) => (
        <div
          key={edge}
          class={`tile-grip grip-${edge}`}
          data-testid="tile-grip"
          data-edge={edge}
          aria-hidden="true"
          onPointerDown={(e) => {
            const el = e.target as HTMLElement | null;
            props.start(e as unknown as PointerEvent, edge, el);
          }}
        />
      ))}
    </>
  );
}

/** What a press may land on without focusing the tile first (see the tile's pointerdown). */
const KEEP_FOCUS = "[data-keep-focus], .tile-head button";

/** What a header double click leaves alone: its buttons, fields and links. */
const HEAD_CONTROLS =
  "button, input, select, textarea, a, [data-no-head-dblclick]";

/** A tile's Minimize and Maximize / Restore buttons (beside its close button). */
function WindowControls(props: {
  maximized: boolean;
  /** What the tile is, for the buttons' labels ("Minimize terminal"). */
  what: string;
  onMinimize(): void;
  onMaximize(): void;
  onRestore(): void;
}) {
  const what = props.what;
  // The tile's own pointerdown focus is skipped (`data-keep-focus`): each action focuses (or moves
  // the focus away) itself.
  const button = (
    testid: string,
    label: string,
    title: string,
    act: () => void,
    glyph: ReactNode,
  ) => (
    <button
      type="button"
      class="tile-ctl"
      data-testid={testid}
      data-part="tile-button"
      data-button={testid.slice("tile-".length)}
      data-keep-focus
      aria-label={label}
      title={title}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        act();
      }}
    >
      <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
        {glyph}
      </svg>
    </button>
  );
  return (
    <>
      {button(
        "tile-minimize",
        `Minimize ${what}`,
        "Minimize",
        props.onMinimize,
        <path d="M1.5 7.5h7" />,
      )}
      {props.maximized
        ? button(
          "tile-restore",
          `Restore ${what}`,
          "Restore",
          props.onRestore,
          <path d="M1.5 3.5h5v5h-5zM3.5 3.5v-2h5v5h-2" />,
        )
        : button(
          "tile-maximize",
          `Maximize ${what}`,
          "Maximize",
          props.onMaximize,
          <path d="M1.5 1.5h7v7h-7z" />,
        )}
    </>
  );
}

/** The tint every sandboxed tile wears. */
const SANDBOX_TINT = "green";

/** An agent tile's hub name, status and unread count (or a terminal reporting OSC 7501 status). */
function AgentBadge(props: { tile: TileInfo | undefined }) {
  const tile = props.tile;
  if (!tile || (!tile.harness && !tile.oscStatus)) return null;
  const unread = tile.unread > 0
    ? `, ${tile.unread} unread message${tile.unread === 1 ? "" : "s"}`
    : "";
  const sourceLabel = tile.harness ?? "osc";
  const statusLabel = tile.oscStatus === "done" && tile.status === "idle"
    ? "done"
    : tile.status;
  return (
    <span
      class="tile-agent"
      data-testid="tile-agent-badge"
      data-status={tile.status}
      data-unread={String(tile.unread)}
      data-session={tile.session ?? ""}
      title={`${tile.name} (${sourceLabel}${
        tile.model ? ` · ${tile.model}` : ""
      }${
        tile.session ? ` · session ${tile.session.slice(0, 8)}` : ""
      }): ${statusLabel}${tile.note ? ` — ${tile.note}` : ""}${unread}`}
    >
      <span class="tile-agent-dot" aria-hidden="true" />
      <span class="tile-agent-name">{tile.name}</span>
      <span class="tile-agent-status">
        {tile.note && tile.oscStatus ? tile.note : statusLabel}
      </span>
      {tile.unread > 0 && (
        <span class="tile-agent-unread" data-testid="tile-agent-unread">
          {tile.unread}
        </span>
      )}
    </span>
  );
}
