// Dedicated Kitty Graphics overlay layer for z-indexed (`z !== 0`) and multi-frame animated
// (`a=f` / `a=a`) terminal placements. Negative z-index placements render beneath terminal text;
// positive z-index placements render above it. Static default-z placements render inline via xterm.

import { useEffect, useState } from "denext";
import type { KittyPlacement } from "../lib/kitty-graphics.ts";

export interface KittyGraphicsOverlayProps {
  placements: readonly KittyPlacement[];
  cellSize: { width: number; height: number };
  reducedMotion?: boolean;
}

function AnimatedKittyPlacement(props: {
  placement: KittyPlacement;
  cellSize: { width: number; height: number };
  reducedMotion?: boolean;
}) {
  const { placement, cellSize } = props;
  const frames = placement.frames;
  const [frameIdx, setFrameIdx] = useState(() =>
    Math.max(0, Math.min(frames.length - 1, placement.currentFrame - 1))
  );

  useEffect(() => {
    setFrameIdx(
      Math.max(0, Math.min(frames.length - 1, placement.currentFrame - 1)),
    );
  }, [placement.currentFrame, frames.length]);

  useEffect(() => {
    if (
      props.reducedMotion ||
      placement.animState !== "running" ||
      frames.length <= 1
    ) {
      return;
    }
    const gap = Math.max(16, frames[frameIdx]?.gapMs ?? 40);
    const timer = setTimeout(() => {
      setFrameIdx((prev) => (prev + 1) % frames.length);
    }, gap);
    return () => clearTimeout(timer);
  }, [
    placement.animState,
    frameIdx,
    frames,
    props.reducedMotion,
  ]);

  const active = frames[frameIdx] ?? frames[0];
  const srcB64 = active?.pngBase64 ?? placement.pngBase64;
  const left = placement.col * cellSize.width + placement.offsetX +
    (active?.offsetX ?? 0);
  const top = placement.row * cellSize.height + placement.offsetY +
    (active?.offsetY ?? 0);
  const width = placement.cols > 0
    ? placement.cols * cellSize.width
    : undefined;
  const height = placement.rows > 0
    ? placement.rows * cellSize.height
    : undefined;

  return (
    <img
      class={`kitty-gfx-item${
        placement.zIndex < 0 ? " is-under-text" : " is-over-text"
      }`}
      data-testid="kitty-gfx-placement"
      data-image-id={placement.imageId}
      data-z={placement.zIndex}
      src={`data:image/png;base64,${srcB64}`}
      alt=""
      draggable={false}
      style={{
        left: `${left}px`,
        top: `${top}px`,
        ...(width !== undefined ? { width: `${width}px` } : {}),
        ...(height !== undefined ? { height: `${height}px` } : {}),
        zIndex: placement.zIndex < 0 ? 0 : 2,
      }}
    />
  );
}

export function KittyGraphicsOverlay(props: KittyGraphicsOverlayProps) {
  const overlayItems = props.placements.filter((p) =>
    p.zIndex !== 0 || p.frames.length > 1
  );
  if (overlayItems.length === 0) return null;
  return (
    <div
      class="kitty-gfx-overlay"
      data-testid="kitty-gfx-overlay"
      aria-hidden="true"
    >
      {overlayItems.map((p) => (
        <AnimatedKittyPlacement
          key={p.key}
          placement={p}
          cellSize={props.cellSize}
          reducedMotion={props.reducedMotion}
        />
      ))}
    </div>
  );
}
