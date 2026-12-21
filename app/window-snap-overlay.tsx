// Visual chrome for OS window edge-snapping and paired side-by-side split resizing:
//
// - `<WindowSnapPreview>` appears only while the user drags the window's titlebar against a
//   display edge or corner, confirming the target tile placement before release.
// - `<WindowSplitNub>` appears along the shared vertical edge when two Qutty windows are tiled
//   side-by-side on the same display, letting the user drag the little vertical "nub" to resize
//   both windows together (double-click resets to 50/50).

import {
  type PairedSplit,
  type SnapZone,
  snapZoneLabel,
} from "../lib/workspace/window-snap.ts";

/** Mini SVG pictogram showing which portion of the screen `zone` fills. */
function ZoneGlyph({ zone }: { zone: SnapZone }) {
  const active = (
    x: number,
    y: number,
    w: number,
    h: number,
  ) => <rect x={x} y={y} width={w} height={h} rx="1.5" fill="currentColor" />;
  return (
    <svg
      class="win-snap-glyph"
      width="20"
      height="14"
      viewBox="0 0 20 14"
      aria-hidden="true"
    >
      <rect
        x="0.75"
        y="0.75"
        width="18.5"
        height="12.5"
        rx="2"
        fill="none"
        stroke="currentColor"
        stroke-opacity="0.45"
        stroke-width="1.2"
      />
      {zone === "left" && active(2.2, 2.2, 7.2, 9.6)}
      {zone === "right" && active(10.6, 2.2, 7.2, 9.6)}
      {zone === "fill" && active(2.2, 2.2, 15.6, 9.6)}
      {zone === "top-left" && active(2.2, 2.2, 7.2, 4.4)}
      {zone === "top-right" && active(10.6, 2.2, 7.2, 4.4)}
      {zone === "bottom-left" && active(2.2, 7.4, 7.2, 4.4)}
      {zone === "bottom-right" && active(10.6, 7.4, 7.2, 4.4)}
      {zone === "center" && active(4.5, 3, 11, 8)}
    </svg>
  );
}

/** Edge-snap release confirmation HUD shown while dragging a window near a screen edge. */
export function WindowSnapPreview({ zone }: { zone: SnapZone | null }) {
  if (!zone) return null;
  return (
    <div
      class={`win-snap-preview is-${zone}`}
      data-testid="win-snap-preview"
      data-zone={zone}
      aria-live="polite"
    >
      <div class="win-snap-badge">
        <ZoneGlyph zone={zone} />
        <span>Release to tile {snapZoneLabel(zone)}</span>
      </div>
    </div>
  );
}

export interface WindowSplitNubProps {
  readonly paired: PairedSplit | null;
  readonly dragRatio: number | null;
  readonly onStartDrag: (ev: PointerEvent) => void;
  readonly onDoubleClick: () => void;
}

/**
 * Sleek vertical resize divider ("nub") rendered on the inner edge of two side-by-side tiled
 * Qutty windows — matching macOS Sequoia / iTerm2's split-window handle.
 */
export function WindowSplitNub({
  paired,
  dragRatio,
  onStartDrag,
  onDoubleClick,
}: WindowSplitNubProps) {
  if (!paired) return null;
  // Left window's shared edge is its RIGHT edge; right window's shared edge is its LEFT edge.
  const edge = paired.mySide === "left" ? "right" : "left";
  const dragging = dragRatio !== null;
  const pctLeft = Math.round((dragRatio ?? paired.ratio) * 100);
  const pctRight = 100 - pctLeft;

  return (
    <div
      class={`win-split-nub is-${edge}${dragging ? " is-dragging" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize split windows"
      aria-valuenow={pctLeft}
      aria-valuemin={20}
      aria-valuemax={80}
      data-testid="win-split-nub"
      data-edge={edge}
      title="Drag to resize split windows · Double-click for 50/50"
      onPointerDown={(e) => onStartDrag(e as unknown as PointerEvent)}
      onDoubleClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onDoubleClick();
      }}
    >
      <span class="win-split-nub-pill" />
      {dragging && (
        <span class="win-split-nub-readout" data-testid="win-split-readout">
          {pctLeft}% / {pctRight}%
        </span>
      )}
    </div>
  );
}
