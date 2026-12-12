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
  if (look === "puppy") {
    return (
      <defs class="companion-look-defs">
        <radialGradient id="companion-puppy-head" cx="0.4" cy="0.32" r="0.76">
          <stop offset="0" stop-color="#fff8ea" />
          <stop offset="0.58" stop-color="#f6dfba" />
          <stop offset="1" stop-color="#dfb882" />
        </radialGradient>
        <linearGradient id="companion-puppy-ear" x1="0" y1="0" x2="0.2" y2="1">
          <stop offset="0" stop-color="#c98647" />
          <stop offset="0.65" stop-color="#ae6c34" />
          <stop offset="1" stop-color="#8d5324" />
        </linearGradient>
        <radialGradient id="companion-puppy-muzzle" cx="0.45" cy="0.3" r="0.78">
          <stop offset="0" stop-color="#fffdf8" />
          <stop offset="0.7" stop-color="#faedd6" />
          <stop offset="1" stop-color="#ebd2ac" />
        </radialGradient>
        <clipPath id="companion-puppy-clip">
          <path d={PUPPY_HEAD} />
        </clipPath>
      </defs>
    );
  }
  if (look === "kitten") {
    return (
      <defs class="companion-look-defs">
        <radialGradient id="companion-kitten-head" cx="0.42" cy="0.32" r="0.76">
          <stop offset="0" stop-color="#fff1df" />
          <stop offset="0.55" stop-color="#f8c897" />
          <stop offset="1" stop-color="#e39c62" />
        </radialGradient>
        <radialGradient id="companion-kitten-muzzle" cx="0.45" cy="0.3" r="0.8">
          <stop offset="0" stop-color="#fffcf7" />
          <stop offset="0.7" stop-color="#fbe9d4" />
          <stop offset="1" stop-color="#eed0b0" />
        </radialGradient>
        <clipPath id="companion-kitten-clip">
          <path d={KITTEN_HEAD} />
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

/** Puppy's head: warm rounded silhouette with cozy cheeks inside Cutie's bead box. */
export const PUPPY_HEAD =
  "M80 47 C94 47 104 54 106.5 66 C108.4 75 107.6 86 103.5 94.5 C98.5 102 90 104.5 80 104.5 " +
  "C70 104.5 61.5 102 56.5 94.5 C52.4 86 51.6 75 53.5 66 C56 54 66 47 80 47 Z";

const PUPPY_EAR =
  "M55.5 57 C47 58.5 41.5 67 40.5 78.5 C39.8 86.5 43.2 92 48.2 91.5 " +
  "C53 91 55.8 84 56.2 74 C56.5 67 56.8 61 55.5 57 Z";

const PUPPY_PATCH =
  "M54.5 62 C59 55.5 70.5 55.5 75.8 61.8 C79.6 66.4 79.4 75.5 74.6 80.2 " +
  "C69.4 85 59.5 84.4 54.6 78.8 C51.6 74.5 51.8 66.2 54.5 62 Z";

/** Puppy: floppy drop ears behind the head, warm golden head + eye patch, cream muzzle and button nose. */
function PuppyBody() {
  return (
    <g class="companion-bead companion-puppy">
      <g class="companion-puppy-ears">
        <path class="companion-puppy-ear is-left" d={PUPPY_EAR} />
        <path class="companion-puppy-ear is-right" d={mirror(PUPPY_EAR)} />
      </g>
      <path class="companion-puppy-head" d={PUPPY_HEAD} />
      <g class="companion-puppy-patch" clip-path="url(#companion-puppy-clip)">
        <path d={PUPPY_PATCH} />
      </g>
      <path
        class="companion-puppy-tuft"
        d="M75.5 48.2 Q77.4 42.8 80.4 45.4 Q82.5 42.4 85 47.6"
      />
      <ellipse
        class="companion-puppy-muzzle"
        cx="80"
        cy="89.8"
        rx="16.2"
        ry="10.4"
      />
      <g class="companion-puppy-nose">
        <path d="M74.4 81.2 C74.4 78.8 85.6 78.8 85.6 81.2 C85.6 83.6 82.6 85.4 80 85.4 C77.4 85.4 74.4 83.6 74.4 81.2 Z" />
        <ellipse
          class="companion-puppy-nose-shine"
          cx="78.1"
          cy="80.7"
          rx="1.6"
          ry="0.85"
        />
      </g>
    </g>
  );
}

/** Kitten's head: plush, slightly wider cheeks inside Cutie's bead box. */
export const KITTEN_HEAD =
  "M80 48.5 C95 48.5 106 56 108 69 C109.6 79 107.2 90 101.5 96.5 C95.8 102.5 88.5 104 80 104 " +
  "C71.5 104 64.2 102.5 58.5 96.5 C52.8 90 50.4 79 52 69 C54 56 65 48.5 80 48.5 Z";

const KITTEN_EAR =
  "M54.2 61.5 C51.4 51.5 51.8 40.2 55.6 34.4 C61.2 37.8 67.4 44.2 70.6 50.6 Z";
const KITTEN_EAR_IN =
  "M56.2 56.5 C54.8 49.4 55.2 42.2 57.5 38.4 C61.4 41 65.2 45.4 67.2 49.6 Z";

const KITTEN_WHISKERS = [
  "M55.5 81.2 Q47.5 79.8 41.5 80.6",
  "M54.8 85.2 Q46.8 85.2 40.5 86.2",
  "M55.8 89.2 Q48.2 90.4 42.4 92.2",
] as const;

/** Kitten: pointed ears with pink inner triangles, tabby stripes, soft twin muzzle, pink nose and whiskers. */
function KittenBody() {
  return (
    <g class="companion-bead companion-kitten">
      <g class="companion-kitten-ears">
        <g class="companion-kitten-ear is-left">
          <path class="companion-kitten-ear-out" d={KITTEN_EAR} />
          <path class="companion-kitten-ear-in" d={KITTEN_EAR_IN} />
        </g>
        <g class="companion-kitten-ear is-right">
          <path class="companion-kitten-ear-out" d={mirror(KITTEN_EAR)} />
          <path class="companion-kitten-ear-in" d={mirror(KITTEN_EAR_IN)} />
        </g>
      </g>
      <path class="companion-kitten-head" d={KITTEN_HEAD} />
      <g
        class="companion-kitten-stripes"
        clip-path="url(#companion-kitten-clip)"
      >
        {/* Forehead tabby stripes (stay above the brows) */}
        <path d="M80 47.5 L80 57.2" />
        <path d="M74.4 48.4 Q75.4 53.2 76.2 56.2" />
        <path d="M85.6 48.4 Q84.6 53.2 83.8 56.2" />
        {/* Side cheek tabby stripes */}
        <path d="M51 73.5 Q55.5 74.2 58.2 75" />
        <path d="M50.8 78.6 Q55.2 79.2 57.8 79.8" />
        <path d="M109 73.5 Q104.5 74.2 101.8 75" />
        <path d="M109.2 78.6 Q104.8 79.2 102.2 79.8" />
      </g>
      <path
        class="companion-kitten-muzzle"
        d="M80 84.4 C83.2 82.8 91.6 83.6 92.2 88.6 C92.7 93 85.4 95 80 92.8 C74.6 95 67.3 93 67.8 88.6 C68.4 83.6 76.8 82.8 80 84.4 Z"
      />
      <path
        class="companion-kitten-nose"
        d="M76.8 81.6 C76.8 80.2 83.2 80.2 83.2 81.6 C83.2 83.1 81.2 84.8 80 84.8 C78.8 84.8 76.8 83.1 76.8 81.6 Z"
      />
      <g class="companion-kitten-whiskers">
        {KITTEN_WHISKERS.map((d, i) => (
          <g key={i}>
            <path d={d} />
            <path d={mirror(d)} />
          </g>
        ))}
      </g>
    </g>
  );
}

/** The body of a built-in look other than Cutie (whose bead companion-face.tsx draws itself). */
export function LookBody({ look }: { look: Exclude<BuiltinLookId, "cutie"> }) {
  switch (look) {
    case "bubbles":
      return <BubblesBody />;
    case "mooey":
      return <MooeyBody />;
    case "puppy":
      return <PuppyBody />;
    case "kitten":
      return <KittenBody />;
  }
}
