// The built-in looks (lib/companion/looks.ts BUILTIN_LOOKS; app/companion/look-bodies.tsx): each
// look drawn in every mood, hot, asleep and in the voice turn, with the same face on its own body;
// Cutie's render unchanged by the others; Bubbles' seeded packing; and each look's glass tint
// (lib/companion/glass.ts).

import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { renderToString } from "denext";
import { jsx } from "denext/jsx-runtime";
import {
  CompanionFace,
  type CompanionFaceProps,
} from "../app/companion/companion-face.tsx";
import {
  KITTEN_HEAD,
  MOOEY_HEAD,
  PUPPY_HEAD,
} from "../app/companion/look-bodies.tsx";
import { MOODS } from "../lib/companion/face-machine.ts";
import { BUILTIN_LOOKS } from "../lib/companion/looks.ts";
import {
  BUBBLES_PACK,
  BUBBLES_SEED,
  packBubbles,
} from "../lib/companion/bubble-pack.ts";
import { companionGlass } from "../lib/companion/glass.ts";
import { themeById } from "../lib/workspace/themes.ts";

function render(props: Partial<CompanionFaceProps>): Promise<string> {
  return renderToString(
    jsx(CompanionFace as never, { state: "idle", ...props }) as never,
  );
}

/** The element of `html` that starts with `open`, whole. */
function element(html: string, open: string): string {
  const at = html.indexOf(open);
  assert(at >= 0, open);
  const tag = /^<(\w+)/.exec(open)![1];
  let depth = 0;
  const re = new RegExp(`<${tag}\\b|</${tag}>`, "g");
  re.lastIndex = at;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return html.slice(at, m.index + m[0].length);
  }
  throw new Error(`unclosed ${open}`);
}

/** The face drawn on the body: the head group without the body (its first child). */
function faceOnHead(html: string, body: string): string {
  const head = element(html, '<g class="companion-head">');
  return head.replace(body, "");
}

const BODY: Record<string, string> = {
  cutie: '<circle class="companion-bead"',
  bubbles: '<g class="companion-bead companion-bubbles"',
  mooey: '<g class="companion-bead companion-mooey"',
  puppy: '<g class="companion-bead companion-puppy"',
  kitten: '<g class="companion-bead companion-kitten"',
};

/** The body element of look `id` in `html` (Denext closes every SVG element with its end tag). */
const bodyOf = (html: string, id: string) => element(html, BODY[id]);

const FACES: [string, Partial<CompanionFaceProps>][] = [
  ...MOODS.map((mood): [string, Partial<CompanionFaceProps>] => [mood, {
    mood,
  }]),
  ["hot", { hot: true }],
  ["asleep", { mood: "sleepy", asleep: true }],
  ["listening", { voice: "listening", level: 3 }],
  ["speaking", { voice: "speaking", level: 2 }],
  ["delighted", { lively: true, expression: "delighted" }],
];

Deno.test("built-in looks: every look draws every face on its own body", async () => {
  for (const look of BUILTIN_LOOKS) {
    for (const [name, props] of FACES) {
      const html = await render({ ...props, builtin: look.id });
      const what = `${look.id} ${name}`;
      assert(html.includes(`data-look-id="${look.id}"`), what);
      // One body, the bead the mood rim and the listening glow ring.
      assertEquals(html.split('class="companion-bead').length, 2, what);
      assert(html.includes(BODY[look.id]), what);
      // The face is drawn on it: brows, eyes, mouth.
      assert(html.includes('class="companion-brows"'), what);
      assert(html.includes('class="companion-eyes"'), what);
      assert(/class="companion-mouth/.test(html), what);
      // The mood on screen: hot over the neutral face.
      const mood = name === "hot" ? "hot" : (props.mood ?? "neutral");
      assert(html.includes(`data-mood="${mood}"`), what);
    }
  }
});

Deno.test("built-in looks: the face is the same drawing on every body", async () => {
  for (const [name, props] of FACES) {
    const cutie = await render({ ...props });
    const face = faceOnHead(cutie, bodyOf(cutie, "cutie"));
    for (const look of BUILTIN_LOOKS) {
      const html = await render({ ...props, builtin: look.id });
      assertEquals(
        faceOnHead(html, bodyOf(html, look.id)),
        face,
        `${look.id} ${name}`,
      );
    }
  }
});

Deno.test("built-in looks: Cutie is the default, drawn as before", async () => {
  const plain = await render({});
  assertEquals(await render({ builtin: "cutie" }), plain);
  assert(plain.includes('data-look-id="cutie"'));
  // Cutie has no body of the other looks, nor their gradients.
  assert(!plain.includes("companion-look-defs"));
  assert(!plain.includes("companion-bubble"));
  assert(!plain.includes("companion-mooey"));
  assert(!plain.includes("companion-puppy"));
  assert(!plain.includes("companion-kitten"));
});

Deno.test("built-in looks: Mooey has ears, horns, spots and a muzzle with nostrils", async () => {
  const html = await render({ builtin: "mooey" });
  for (
    const part of [
      "companion-mooey-ear",
      "companion-mooey-horns",
      "companion-mooey-head",
      "companion-mooey-spots",
      "companion-mooey-muzzle",
      "companion-mooey-nostrils",
    ]
  ) assert(html.includes(`class="${part}`), part);
  assertEquals(
    element(html, '<g class="companion-mooey-horns">').split("<path").length -
      1,
    2,
  );
  // The spots stay on the head.
  assert(html.includes('clip-path="url(#companion-mooey-clip)"'));
  assert(html.includes('id="companion-mooey-clip"'));
  // The head is Mooey's own outline, not a ball, and the spots' clip follows it.
  assert(html.includes(`<path class="companion-mooey-head" d="${MOOEY_HEAD}"`));
  assertEquals(html.split(`d="${MOOEY_HEAD}"`).length - 1, 2);
});

Deno.test("built-in looks: Mooey's head is narrower than tall, inside the bead's box", () => {
  const nums = MOOEY_HEAD.match(/-?[\d.]+/g)!.map(Number);
  const xs = nums.filter((_, i) => i % 2 === 0);
  const ys = nums.filter((_, i) => i % 2 === 1);
  const width = Math.max(...xs) - Math.min(...xs);
  const height = Math.max(...ys) - Math.min(...ys);
  // The control points bound the curve; the outline itself is about 0.86.
  const ratio = width / height;
  assert(ratio > 0.8 && ratio < 0.9, String(ratio));
  // Within Cutie's bead box (centre (80, 76), radius 29, plus a little), so the face fits.
  assert(Math.min(...xs) >= 50 && Math.max(...xs) <= 110);
  assert(Math.min(...ys) >= 44 && Math.max(...ys) <= 106);
});

Deno.test("built-in looks: Puppy has floppy ears, eye patch, tuft, muzzle and button nose", async () => {
  const html = await render({ builtin: "puppy" });
  for (
    const part of [
      "companion-puppy-ear",
      "companion-puppy-head",
      "companion-puppy-patch",
      "companion-puppy-tuft",
      "companion-puppy-muzzle",
      "companion-puppy-nose",
      "companion-puppy-nose-shine",
    ]
  ) assert(html.includes(`class="${part}`), part);
  assertEquals(
    element(html, '<g class="companion-puppy-ears">').split("<path").length - 1,
    2,
  );
  // Eye patch clips cleanly to Puppy's head.
  assert(html.includes('clip-path="url(#companion-puppy-clip)"'));
  assert(html.includes('id="companion-puppy-clip"'));
  assert(html.includes(`<path class="companion-puppy-head" d="${PUPPY_HEAD}"`));
  assertEquals(html.split(`d="${PUPPY_HEAD}"`).length - 1, 2);
  // Head sits inside Cutie's bead box so the shared face fits.
  const nums = PUPPY_HEAD.match(/-?[\d.]+/g)!.map(Number);
  const xs = nums.filter((_, i) => i % 2 === 0);
  const ys = nums.filter((_, i) => i % 2 === 1);
  assert(Math.min(...xs) >= 50 && Math.max(...xs) <= 110);
  assert(Math.min(...ys) >= 44 && Math.max(...ys) <= 106);
});

Deno.test("built-in looks: Kitten has pointed ears, tabby stripes, muzzle, nose and whiskers", async () => {
  const html = await render({ builtin: "kitten" });
  for (
    const part of [
      "companion-kitten-ear-out",
      "companion-kitten-ear-in",
      "companion-kitten-head",
      "companion-kitten-stripes",
      "companion-kitten-muzzle",
      "companion-kitten-nose",
      "companion-kitten-whiskers",
    ]
  ) assert(html.includes(`class="${part}`), part);
  assertEquals(
    element(html, '<g class="companion-kitten-ears">').split(
      "companion-kitten-ear-in",
    ).length - 1,
    2,
  );
  // Three whisker strokes per side (six total).
  assertEquals(
    element(html, '<g class="companion-kitten-whiskers">').split("<path")
      .length - 1,
    6,
  );
  // Tabby stripes clip cleanly to Kitten's head.
  assert(html.includes('clip-path="url(#companion-kitten-clip)"'));
  assert(html.includes('id="companion-kitten-clip"'));
  assert(
    html.includes(`<path class="companion-kitten-head" d="${KITTEN_HEAD}"`),
  );
  assertEquals(html.split(`d="${KITTEN_HEAD}"`).length - 1, 2);
  // Head sits inside Cutie's bead box so the shared face fits.
  const nums = KITTEN_HEAD.match(/-?[\d.]+/g)!.map(Number);
  const xs = nums.filter((_, i) => i % 2 === 0);
  const ys = nums.filter((_, i) => i % 2 === 1);
  assert(Math.min(...xs) >= 50 && Math.max(...xs) <= 110);
  assert(Math.min(...ys) >= 44 && Math.max(...ys) <= 106);
});

Deno.test("built-in looks: Bubbles packs the same bubbles every time, inside Cutie's ball", async () => {
  const a = packBubbles(BUBBLES_SEED);
  assertEquals(packBubbles(BUBBLES_SEED), a);
  assertNotEquals(packBubbles(BUBBLES_SEED + 1), a);
  assert(a.length >= 20 && a.length <= 80, `${a.length} bubbles`);
  const { cx, cy, radius, minR, maxR, gap } = BUBBLES_PACK;
  for (const [i, b] of a.entries()) {
    assert(b.r >= minR - 0.01 && b.r <= maxR, `bubble ${i}: r ${b.r}`);
    assert(
      Math.hypot(b.cx - cx, b.cy - cy) + b.r <= radius + 0.02,
      `bubble ${i} inside the ball`,
    );
    for (const c of a.slice(i + 1)) {
      assert(
        Math.hypot(b.cx - c.cx, b.cy - c.cy) >= b.r + c.r + gap - 0.02,
        `bubbles apart: ${JSON.stringify([b, c])}`,
      );
    }
  }
  // Biggest first.
  for (let i = 1; i < a.length; i++) assert(a[i - 1].r >= a[i].r);
  // Drawn: one ball and one highlight each.
  const html = await render({ builtin: "bubbles" });
  assertEquals(
    html.split('class="companion-bubble-ball').length - 1,
    a.length,
  );
  assertEquals(
    html.split('class="companion-bubble-shine"').length - 1,
    a.length,
  );
});

Deno.test("built-in looks: the glass behind the companion takes each look's colour", () => {
  for (const id of ["paper", "sea-glass"]) {
    const theme = themeById(id);
    const plain = companionGlass(theme);
    // Cutie (no tint) is the theme's, as before.
    assertEquals(companionGlass(theme, null), plain);
    const tinted = BUILTIN_LOOKS.flatMap((l) =>
      l.tint ? [companionGlass(theme, l.tint)] : []
    );
    assertEquals(tinted.length, 4);
    for (const g of tinted) assertNotEquals(g.tint, plain.tint);
    assertEquals(new Set(tinted.map((g) => g.tint)).size, 4);
    // A tint that is no colour is ignored.
    assertEquals(companionGlass(theme, "pink"), plain);
  }
});
