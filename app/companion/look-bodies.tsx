// The built-in looks' bodies (Settings → Companion → Look; lib/companion/looks.ts BUILTIN_LOOKS):
// what app/companion/companion-face.tsx draws under the face in place of Cutie's steel bead. The
// face on top (brows, eyes, mouth, each mood's extras, the hot face, the voice turn, the lively
// moves) is the same drawing for every look, in the same place, so every mood reads on each body.
//
// - Bubbles: Cutie's ball made of small bubbles packed together (lib/companion/bubble-pack.ts, a
//   seeded layout, so it is the same every time), each with a soft highlight, over a darker core
//   that shows between them. With Lively on they wobble gently (public/styles.css, "Built-in
//   looks"; still with reduced motion).
// - Mooey: a cow's head. A cream head a little taller than wide (not a ball: narrower at the
//   forehead, fuller at the cheeks, `MOOEY_HEAD`) with caramel spots, floppy ears out to the sides,
//   two small horns on top, a tuft, and a wide soft pink muzzle with nostrils that makes the chin,
//   the face's mouth on it.
//
// Each body carries `.companion-bead`, as Cutie's bead does, so the mood rim, the listening glow and
// the tests' measures of the head work on every look. Shapes here, colours from the gradients below
// and public/styles.css (whose custom properties a skin may change: docs/skins.md).
//
// Pure: no hooks, like companion-face.tsx.
import type { BuiltinLookId } from "../../lib/companion/looks.ts";
import { BUBBLES_SEED, packBubbles } from "../../lib/companion/bubble-pack.ts";

/** Bubbles' bubbles, packed once (the same every time: the layout is seeded). */
const BUBBLES = packBubbles(BUBBLES_SEED);

/** A bubble's tint: most are sky blue, a few lilac or mint, like light on soap. */
const bubbleFill = (i: number) =>
  i % 7 === 3 ? "lilac" : i % 5 === 1 ? "mint" : "sky";

/** The highlight on a bubble of radius `r` at (x, y): a short arc up and to the left. */
const shine = (x: number, y: number, r: number) => {
  const k = r * 0.62;
  const a0 = (200 * Math.PI) / 180;
  const a1 = (255 * Math.PI) / 180;
  const p = (a: number) =>
    `${(x + k * Math.cos(a)).toFixed(2)} ${(y + k * Math.sin(a)).toFixed(2)}`;
  return `M${p(a0)} A${k.toFixed(2)} ${k.toFixed(2)} 0 0 1 ${p(a1)}`;
};

/** A radial gradient for a bubble: white at the highlight, deeper at the rim. */
function BubbleGradient(
  { id, stops }: { id: string; stops: readonly [string, string, string] },
) {
  return (
    <radialGradient id={id} cx="0.36" cy="0.32" r="0.78">
      <stop offset="0" stop-color="#ffffff" />
      <stop offset="0.38" stop-color={stops[0]} />
      <stop offset="0.82" stop-color={stops[1]} />
      <stop offset="1" stop-color={stops[2]} />
    </radialGradient>
  );
}

/** The gradients a look's body uses (none for Cutie, whose bead's are the face's own). */
export function LookDefs({ look }: { look: BuiltinLookId }) {
  if (look === "bubbles") {
    return (
      <defs class="companion-look-defs">
        <radialGradient id="companion-bubbles-core" cx="0.4" cy="0.36" r="0.7">
          <stop offset="0" stop-color="#bfe6f6" />
          <stop offset="0.7" stop-color="#5fa9cf" />
          <stop offset="1" stop-color="#3a7ea6" />
        </radialGradient>
        <BubbleGradient
          id="companion-bubble-sky"
          stops={["#d4f0fb", "#86cdea", "#4f9fc8"]}
        />
        <BubbleGradient
          id="companion-bubble-lilac"
          stops={["#e6e0fb", "#b6a9ee", "#8473c9"]}
        />
        <BubbleGradient
          id="companion-bubble-mint"
          stops={["#d8f6ec", "#92dcc4", "#53a98f"]}
        />
      </defs>
    );
  }
  if (look === "mooey") {
    return (
      <defs class="companion-look-defs">
        <radialGradient id="companion-mooey-head" cx="0.4" cy="0.34" r="0.74">
          <stop offset="0" stop-color="#ffffff" />
          <stop offset="0.55" stop-color="#fbf5ec" />
          <stop offset="1" stop-color="#e3d6c3" />
        </radialGradient>
        <radialGradient id="companion-mooey-muzzle" cx="0.42" cy="0.3" r="0.8">
          <stop offset="0" stop-color="#ffe1e6" />
          <stop offset="0.6" stop-color="#f6b9c5" />
          <stop offset="1" stop-color="#e895a8" />
        </radialGradient>
        <linearGradient id="companion-mooey-horn" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stop-color="#e9d6a8" />
          <stop offset="1" stop-color="#fff6de" />
        </linearGradient>
        <clipPath id="companion-mooey-clip">
          <path d={MOOEY_HEAD} />
        </clipPath>
      </defs>
    );
  }
  return null;
}

/** Bubbles: the core, then each bubble with its highlight. */
function BubblesBody() {
  return (
    <g class="companion-bead companion-bubbles">
      <circle class="companion-bubbles-core" cx="80" cy="76" r="27.6" />
      {BUBBLES.map((b, i) => (
        <g
          key={i}
          class="companion-bubble"
          style={{ "--bubble-delay": `${-((i * 0.61) % 3.4).toFixed(2)}s` }}
        >
          <circle
            class={`companion-bubble-ball is-${bubbleFill(i)}`}
            cx={String(b.cx)}
            cy={String(b.cy)}
            r={String(b.r)}
          />
          <path
            class="companion-bubble-shine"
            d={shine(b.cx, b.cy, b.r)}
            stroke-width={Math.max(0.5, b.r * 0.17).toFixed(2)}
          />
        </g>
      ))}
    </g>
  );
}

/** `d` mirrored across the face's centre line (x 80): the right ear, horn or spot from the left. */
const mirror = (d: string) =>
  d.replace(
    /([MLCQ ])(-?[\d.]+) (-?[\d.]+)/g,
    (_all, cmd: string, x: string, y: string) =>
      `${cmd}${+(160 - Number(x)).toFixed(2)} ${y}`,
  );

/**
 * Mooey's head: about 51 wide by 59.5 tall (0.86), narrower at the forehead (y 45) and fullest at
 * the cheeks (x 54.5 to 105.5 around y 80 to 86), rounding down into the chin, which the muzzle
 * covers. Inside the bead's box, so the shared face sits on it: the brows (x 61 to 99) and the
 * cheeks' blush (x 56 to 104 at y 85) stay on the head. Also the clip of the spots and the hot
 * flush (public/styles.css).
 */
export const MOOEY_HEAD =
  "M80 45 C91 45 100 49 102.5 58 C104.8 66 105.9 76 105.5 86 C105 97 95 104.5 80 104.5 " +
  "C65 104.5 55 97 54.5 86 C54.1 76 55.2 66 57.5 58 C60 49 69 45 80 45 Z";

const HORN =
  "M63.6 51.6 C61 47.4 60.2 42.4 61.6 38.6 C64.8 41.6 68.2 45.2 70.2 48.8 Z";
const SPOTS = [
  // Around the left eye.
  "M49 59 C51 50.5 61 47 68.5 50.5 C75 53.5 74.6 61.5 70.6 66 C66.6 70.4 57.4 70.6 51.6 68.4 C49 66 48.4 62 49 59 Z",
  // The right of the crown.
  "M88.6 49.6 C94.6 46.6 103.4 50.4 105.6 56.6 C106.6 61.8 101.4 64.4 97.2 61.4 C93.2 58.4 86.6 54.8 88.6 49.6 Z",
  // A small one low on the left cheek (mostly under the muzzle).
  "M53.6 84.4 C54.6 80 61 79 63 83 C64.2 87.2 59.4 90.4 56 89.4 C54.4 88.6 53.4 86.4 53.6 84.4 Z",
] as const;

/** Mooey: ears and horns behind the head, the head and its spots, the tuft, the muzzle. */
function MooeyBody() {
  return (
    <g class="companion-bead companion-mooey">
      <g class="companion-mooey-ears">
        <g transform="rotate(-20 51 64)">
          <ellipse
            class="companion-mooey-ear"
            cx="51"
            cy="64"
            rx="8.8"
            ry="4.8"
          />
          <ellipse
            class="companion-mooey-ear-in"
            cx="50.1"
            cy="64.2"
            rx="5.4"
            ry="2.6"
          />
        </g>
        <g transform="rotate(20 109 64)">
          <ellipse
            class="companion-mooey-ear"
            cx="109"
            cy="64"
            rx="8.8"
            ry="4.8"
          />
          <ellipse
            class="companion-mooey-ear-in"
            cx="109.9"
            cy="64.2"
            rx="5.4"
            ry="2.6"
          />
        </g>
      </g>
      <g class="companion-mooey-horns">
        <path d={HORN} />
        <path d={mirror(HORN)} />
      </g>
      <path class="companion-mooey-head" d={MOOEY_HEAD} />
      <g class="companion-mooey-spots" clip-path="url(#companion-mooey-clip)">
        {SPOTS.map((d, i) => <path key={i} d={d} />)}
      </g>
      <path
        class="companion-mooey-tuft"
        d="M74.6 47.6 Q75.6 42.6 79.4 44.4 Q80.6 40.6 84 43.4 Q86.4 42.4 86 46.6"
      />
      <ellipse
        class="companion-mooey-muzzle"
        cx="80"
        cy="92.3"
        rx="22.5"
        ry="12.6"
      />
      <g class="companion-mooey-nostrils">
        <ellipse
          cx="66.8"
          cy="93"
          rx="2.1"
          ry="1.4"
          transform="rotate(-28 66.8 93)"
        />
        <ellipse
          cx="93.2"
          cy="93"
          rx="2.1"
          ry="1.4"
          transform="rotate(28 93.2 93)"
        />
      </g>
    </g>
  );
}

/** The body of a built-in look other than Cutie (whose bead companion-face.tsx draws itself). */
export function LookBody({ look }: { look: Exclude<BuiltinLookId, "cutie"> }) {
  return look === "bubbles" ? <BubblesBody /> : <MooeyBody />;
}
