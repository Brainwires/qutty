/**
 * Mouse-up focus deferral for unfocused tiles (app/tile-cluster.tsx, app/web-tile.tsx).
 *
 * In recency / cascade / master layouts, promoting an unfocused tile to active immediately swaps
 * it into the largest leftmost slot. Transferring focus on `pointerdown` (or on a native web
 * view's `focus-change` at mouse-down) yanks the tile out from under the cursor mid-drag — making
 * it impossible to drag links, images, files, or selected text from an inactive tile into the
 * active tile.
 *
 * Waiting until mouse-up solves both:
 * - While the primary button is held down, the layout stays frozen so cross-tile drags work.
 * - On release inside the tile (normal click or in-tile selection), focus transfers cleanly.
 * - On release outside the tile (dragged from inactive tile and dropped onto the active tile),
 *   focus transfer is cancelled so the active tile stays in place.
 *
 * Pure over its injected pointer/window/timer dependencies (`tests/defer_focus_test.ts`).
 *
 * @module
 */

import {
  screenPointerToClient,
  type ScreenRect,
} from "../companion/face-life.ts";

/** A rectangle in viewport CSS pixels (`DOMRect`-compatible). */
export interface ClientRectLike {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** Pointer snapshot returned by `getPointer()` (`denext/desktop/window`). */
export interface PointerSnapshot {
  readonly x: number;
  readonly y: number;
  readonly buttons: number;
  readonly window?: string | null;
}

/** Window screen-geometry snapshot returned by `getWindowState()`. */
export interface WindowRectSnapshot {
  readonly contentBounds?: ScreenRect | null;
  readonly bounds?: ScreenRect | null;
  readonly scaleFactor?: number | null;
}

/** Primary mouse button bit in `DesktopPointer.buttons` / DOM `PointerEvent.buttons`. */
const PRIMARY_BUTTON_MASK = 1;

/** Default OS pointer polling interval while a native web view mouse-down is held. */
const NATIVE_FOCUS_POLL_MS = 35;

/** Upper bound on waiting for mouse-up before giving up (guards against lost pointer events). */
const NATIVE_FOCUS_MAX_WAIT_MS = 30_000;

/**
 * Whether releasing the pointer at `release` (viewport CSS px) should transfer focus to a tile
 * occupying `tileRect`.
 *
 * - `release === null` (coordinates unavailable): defaults to `true` so clicks are never swallowed.
 * - Inside `tileRect` (click or in-tile selection): `true`.
 * - Outside `tileRect` (dragged from this inactive tile onto another tile/window): `false`.
 */
export function shouldTransferFocusOnRelease(
  tileRect: ClientRectLike | null | undefined,
  release: { readonly x: number; readonly y: number } | null,
): boolean {
  if (!tileRect || !release) return true;
  if (
    !Number.isFinite(release.x) || !Number.isFinite(release.y) ||
    tileRect.right <= tileRect.left || tileRect.bottom <= tileRect.top
  ) {
    return true;
  }
  return (
    release.x >= tileRect.left &&
    release.x <= tileRect.right &&
    release.y >= tileRect.top &&
    release.y <= tileRect.bottom
  );
}

/** Options for {@linkcode deferNativeTileFocus}. */
export interface DeferNativeFocusOptions {
  /** Read the current OS pointer & button bitmask (null/undefined off desktop). */
  getPointer(): Promise<PointerSnapshot | null>;
  /** Read the window's screen bounds for mapping screen coordinates to CSS viewport pixels. */
  getWindowRect(): Promise<WindowRectSnapshot | null>;
  /** Read the inactive tile's current viewport rectangle (`getBoundingClientRect()`). */
  getTileRect(): ClientRectLike | null;
  /** Read the page's current CSS viewport size. */
  getViewport(): { readonly width: number; readonly height: number };
  /** Transfer workspace focus to this tile. */
  onCommit(): void;
  /** Called when focus transfer is cancelled (pointer released outside this tile after a drag). */
  onCancel?(): void;
  /** Poll interval in ms while the primary mouse button remains held. */
  pollMs?: number;
  /** Safety timeout in ms before abandoning a stuck button state. */
  maxWaitMs?: number;
  /** Injectable clock for deterministic unit tests. */
  now?(): number;
  /** Injectable timer for deterministic unit tests. */
  setTimeoutFn?: (fn: () => void, ms: number) => number;
  clearTimeoutFn?: (id: number) => void;
}

/**
 * Defer transferring workspace focus on a native web view's `focus-change` event while the
 * primary mouse button is still held down (e.g. starting a drag from an inactive web tile).
 *
 * - Off desktop (`getPointer()` returns `null`) or when the primary button is already released
 *   (fast click, keyboard Tab): commits immediately.
 * - While primary button is held (`(buttons & 1) !== 0`): polls until release, then commits only
 *   if the pointer was released inside this tile; otherwise cancels so the active tile stays put.
 *
 * Returns a `cancel()` handle to abort if the view blurs, unmounts, or already gains focus.
 */
export function deferNativeTileFocus(
  opts: DeferNativeFocusOptions,
): () => void {
  const pollMs = opts.pollMs ?? NATIVE_FOCUS_POLL_MS;
  const maxWaitMs = opts.maxWaitMs ?? NATIVE_FOCUS_MAX_WAIT_MS;
  const now = opts.now ?? (() => Date.now());
  const setTimer = opts.setTimeoutFn ??
    ((fn: () => void, ms: number) =>
      globalThis.setTimeout(fn, ms) as unknown as number);
  const clearTimer = opts.clearTimeoutFn ??
    ((id: number) => globalThis.clearTimeout(id));

  let cancelled = false;
  let timerId: number | null = null;
  let windowRect: WindowRectSnapshot | null | undefined = undefined;
  let windowRectPromise: Promise<void> | null = null;
  const startedAt = now();

  const stop = () => {
    cancelled = true;
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
  };

  const ensureWindowRect = () => {
    if (windowRect !== undefined) return Promise.resolve();
    if (!windowRectPromise) {
      windowRectPromise = opts.getWindowRect().then(
        (r) => {
          windowRect = r;
        },
        () => {
          windowRect = null;
        },
      );
    }
    return windowRectPromise;
  };

  const finishOnRelease = async (p: PointerSnapshot) => {
    await ensureWindowRect();
    if (cancelled) return;
    const content = windowRect?.contentBounds ?? windowRect?.bounds;
    const release = content
      ? screenPointerToClient(
        { x: p.x, y: p.y },
        content,
        opts.getViewport(),
        windowRect?.scaleFactor,
      )
      : null;
    if (shouldTransferFocusOnRelease(opts.getTileRect(), release)) {
      stop();
      opts.onCommit();
    } else {
      stop();
      opts.onCancel?.();
    }
  };

  const step = async (initial: boolean) => {
    if (cancelled) return;
    let p: PointerSnapshot | null = null;
    try {
      p = await opts.getPointer();
    } catch {
      p = null;
    }
    if (cancelled) return;
    if (!p) {
      stop();
      opts.onCommit();
      return;
    }
    const primaryDown = (p.buttons & PRIMARY_BUTTON_MASK) !== 0;
    if (!primaryDown) {
      if (initial) {
        stop();
        opts.onCommit();
        return;
      }
      await finishOnRelease(p);
      return;
    }
    // Primary button is still held down: fetch window bounds in the background and wait for release.
    void ensureWindowRect();
    if (now() - startedAt >= maxWaitMs) {
      stop();
      opts.onCancel?.();
      return;
    }
    timerId = setTimer(() => {
      timerId = null;
      void step(false);
    }, pollMs);
  };

  void step(true);
  return stop;
}
