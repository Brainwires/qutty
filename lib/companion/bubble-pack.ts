/**
 * Bubbles' body (Settings → Companion → Look → Bubbles; app/companion/look-bodies.tsx): many small
 * bubbles packed into the round shape of Cutie's bead. The layout is seeded, so the same seed
 * always packs the same bubbles: the look never changes between launches, windows or the picker's
 * thumbnail.
 *
 * Pure and client-safe.
 *
 * @module
 */

/** One bubble: its centre and radius, in the drawing's units. */
export interface Bubble {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
}

/** Where and how the bubbles are packed. */
export interface PackOptions {
  /** The ball's centre and radius (Cutie's bead: (80, 76), 29). */
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
  /** The biggest and smallest bubble's radius. */
  readonly maxR: number;
  readonly minR: number;
  /** The space left between two bubbles. */
  readonly gap: number;
  /** How many places are tried: more packs tighter. */
  readonly tries: number;
}

/** Bubbles' own packing: Cutie's bead filled with bubbles of radius 2 to 8.2. */
export const BUBBLES_PACK: PackOptions = {
  cx: 80,
  cy: 76,
  radius: 29,
  maxR: 8.2,
  minR: 2.0,
  gap: 0.4,
  tries: 9000,
};

/** The seed Bubbles is packed with. */
export const BUBBLES_SEED = 0x5eed_b0b5;

/** A small seeded random number generator (mulberry32): the same seed, the same numbers. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * Bubbles packed into a circle: points are tried at random (seeded) inside the circle, and each
 * gets the biggest bubble that fits there, up to `maxR`, keeping `gap` from the others and staying
 * inside the circle; one that would be smaller than `minR` is not placed. The biggest are placed
 * first (the tries start with room for them), so the ball is a few big bubbles with small ones
 * filling between them, and its edge is the bubbles' own round edges.
 *
 * @returns The bubbles, biggest first, rounded to 0.01.
 */
export function packBubbles(
  seed: number,
  opts: PackOptions = BUBBLES_PACK,
): Bubble[] {
  const next = random(seed);
  const out: Bubble[] = [];
  for (let i = 0; i < opts.tries; i++) {
    // Uniform in the disk.
    const a = next() * Math.PI * 2;
    const d = Math.sqrt(next()) * opts.radius;
    const x = opts.cx + d * Math.cos(a);
    const y = opts.cy + d * Math.sin(a);
    // Early tries only take big bubbles, later ones any size, so the big ones come first.
    const cap = opts.maxR -
      (opts.maxR - opts.minR) * Math.min(1, i / (opts.tries * 0.6));
    let r = Math.min(opts.maxR, opts.radius - d);
    for (const b of out) {
      r = Math.min(r, Math.hypot(x - b.cx, y - b.cy) - b.r - opts.gap);
      if (r < opts.minR) break;
    }
    if (r < opts.minR || r < cap) continue;
    out.push({ cx: round(x), cy: round(y), r: round(r - 0.005) });
  }
  return out.sort((p, q) => q.r - p.r);
}
