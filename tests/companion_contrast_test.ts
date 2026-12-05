// The companion's buttons read on their own discs (public/styles.css `.companion-overlay`
// `--companion-button-*`): the round ones beside the head (the mic, Summarize, voice mode, Stop),
// the bubble's and the transcript review's pills, and the chat box's send button, in every theme
// and in the Classic skin. The tokens are read from the stylesheet and resolved against each
// theme's chrome tokens (lib/workspace/themes.ts), as the page's CSS would; then each pair is held
// to WCAG 2 contrast: 4.5:1 for an icon or a label on its button, 3:1 for a state told apart by its
// fill (the listening mic) or for the icon on that fill. The looks (Cutie, Bubbles, Mooey) recolour
// only their bodies and the glass card, never these tokens, and every button paints its own opaque
// disc, so the ratios hold in-window, in the floating window and on the glass card over a web page.

import { assert, assertEquals } from "@std/assert";
import { type ColorTheme, THEMES } from "../lib/workspace/themes.ts";
import { CLASSIC_MANIFEST } from "../lib/skins/builtin.ts";
import { effectiveTheme } from "../lib/skins/skin.ts";

const ROOT = new URL("../", import.meta.url);
const CSS = (await Deno.readTextFile(new URL("public/styles.css", ROOT)))
  .replace(/\/\*[\s\S]*?\*\//g, "");

type Rgb = readonly [number, number, number];

/** The declarations of every rule whose selector list is exactly `selector`, merged in order. */
function rule(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1].trim().replace(/\s+/g, " ") !== selector) continue;
    for (const d of m[2].split(";")) {
      const i = d.indexOf(":");
      if (i < 0) continue;
      out[d.slice(0, i).trim()] = d.slice(i + 1).trim().replace(/\s+/g, " ");
    }
  }
  return out;
}

/** The companion's palette: every `--companion-*` token `.companion-overlay` sets. */
const PALETTE = Object.fromEntries(
  Object.entries(rule(".companion-overlay")).filter(([k]) =>
    k.startsWith("--companion-")
  ),
);

/** Split `s` at its top-level commas. */
function args(s: string): string[] {
  const out: string[] = [];
  let depth = 0, from = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")") depth--;
    else if (s[i] === "," && depth === 0) {
      out.push(s.slice(from, i).trim());
      from = i + 1;
    }
  }
  out.push(s.slice(from).trim());
  return out;
}

/** The variables in scope for `theme`: its chrome tokens, their triplets, the palette. */
function scope(theme: ColorTheme): Record<string, string> {
  const vars: Record<string, string> = { ...PALETTE };
  for (const [k, v] of Object.entries(theme.chrome)) {
    vars[k] = v;
    if (/^#[0-9a-f]{6}$/i.test(v)) {
      const n = parseInt(v.slice(1), 16);
      vars[`${k}-rgb`] = `${n >> 16}, ${(n >> 8) & 255}, ${n & 255}`;
    }
  }
  return vars;
}

/** `value` with every `var(--x)` replaced by its value, recursively. */
function substitute(value: string, vars: Record<string, string>): string {
  for (let i = 0; i < 20 && value.includes("var("); i++) {
    value = value.replace(/var\((--[\w-]+)\)/g, (_, name: string) => {
      assert(name in vars, `${name} is defined`);
      return vars[name];
    });
  }
  assert(!value.includes("var("), `resolved: ${value}`);
  return value;
}

/** A resolved CSS colour (`#rrggbb`, `#fff`, `rgb(r, g, b)`, `color-mix(in srgb, a p%, b)`). */
function evaluate(value: string): Rgb {
  const v = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) {
    const n = parseInt(v.slice(1), 16);
    return [n >> 16, (n >> 8) & 255, n & 255];
  }
  if (/^#[0-9a-f]{3}$/i.test(v)) {
    return [1, 2, 3].map((i) => parseInt(v[i] + v[i], 16)) as unknown as Rgb;
  }
  const rgb = /^rgb\(([^()]*)\)$/.exec(v);
  if (rgb) {
    const [r, g, b] = rgb[1].split(/[\s,]+/).filter(Boolean).map(Number);
    return [r, g, b];
  }
  const mix = /^color-mix\((.*)\)$/.exec(v);
  if (mix) {
    const [space, a, b] = args(mix[1]);
    assertEquals(space, "in srgb");
    const pa = /^(.*)\s+([\d.]+)%$/.exec(a);
    assert(pa, `a percentage on the first colour: ${a}`);
    const p = Number(pa[2]) / 100;
    const ca = evaluate(pa[1]), cb = evaluate(b);
    return [0, 1, 2].map((i) => ca[i] * p + cb[i] * (1 - p)) as unknown as Rgb;
  }
  throw new Error(`can't evaluate ${v}`);
}

/** A token or a value, resolved in `theme`. */
function color(theme: ColorTheme, value: string): Rgb {
  const vars = scope(theme);
  return evaluate(substitute(value, vars));
}

/** WCAG 2 relative luminance. */
function luminance(c: Rgb): number {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio (1–21). */
function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Every theme, and the Classic skin's colours (over Paper), by name. */
const PALETTES: readonly (readonly [string, ColorTheme])[] = [
  ...THEMES.map((t) => [t.id, t] as const),
  ["classic", effectiveTheme(THEMES[0], CLASSIC_MANIFEST, true)],
];

/** What each button draws (its foreground on its background), and how much contrast it needs. */
const PAIRS: readonly [string, string, string, number][] = [
  [
    "a button's icon or label (round, or a pill)",
    "var(--companion-button-fg)",
    "var(--companion-button-bg)",
    4.5,
  ],
  [
    "the first pill's label and the send arrow, on the wire",
    "var(--accent-ink)",
    "var(--companion-wire)",
    4.5,
  ],
  [
    "the listening mic's icon, on red",
    "var(--companion-button-live-fg)",
    "var(--red)",
    3,
  ],
  [
    "the transcribing mic's icon, on amber",
    "var(--companion-button-live-fg)",
    "var(--amber)",
    3,
  ],
  [
    "the listening mic's fill, told from an idle disc",
    "var(--red)",
    "var(--companion-button-bg)",
    3,
  ],
  [
    "the Stop button's icon",
    "var(--red)",
    "var(--companion-button-bg)",
    3,
  ],
  [
    "voice mode's icon, on",
    "var(--accent)",
    "var(--companion-button-bg)",
    3,
  ],
];

Deno.test("companion buttons: the tokens are in the companion's palette", () => {
  for (
    const t of [
      "--companion-button-bg",
      "--companion-button-fg",
      "--companion-button-edge",
      "--companion-button-live-fg",
    ]
  ) {
    assert(t in PALETTE, `${t} is set on .companion-overlay`);
  }
  // The bubble's ink, tinted toward the wire: never the wire's dark edge again.
  assert(PALETTE["--companion-button-fg"].includes("var(--companion-ink)"));
  assertEquals(PALETTE["--companion-button-bg"], "var(--companion-bubble)");
});

Deno.test("companion buttons: every button paints its colours from the tokens", () => {
  const uses = (selector: string, prop: string, value: string) =>
    assertEquals(rule(selector)[prop], value, `${selector} { ${prop} }`);
  const round = ".companion-overlay .voice-buttons button";
  uses(round, "background", "var(--companion-button-bg)");
  uses(round, "color", "var(--companion-button-fg)");
  const pills = [
    ".companion-overlay .bubble-actions button",
    ".companion-overlay .voice-review-actions button",
  ];
  for (const pill of pills) {
    uses(pill, "color", "var(--companion-button-fg)");
    const edge = rule(pill)["border-color"] ?? rule(pill).border;
    assert(
      edge.endsWith("var(--companion-button-edge)"),
      `${pill}: its rim is the button edge (${edge})`,
    );
    uses(`${pill}:first-child`, "color", "var(--accent-ink)");
    uses(`${pill}:first-child`, "background", "var(--companion-wire)");
  }
  // The review's pills sit on the chat box's paper, not a fixed white.
  uses(pills[1], "background", "var(--companion-button-bg)");
  uses(".companion-overlay .companion-chat-send", "color", "var(--accent-ink)");
  uses(
    ".companion-overlay .companion-chat-send",
    "background",
    "var(--companion-wire)",
  );
  uses(
    '.companion-overlay .voice-mic[data-phase="transcribing"]',
    "color",
    "var(--companion-button-live-fg)",
  );
  uses(
    '.companion-overlay .voice-mic[data-phase="listening"], .companion-overlay .voice-mic[data-phase="starting"]',
    "color",
    "var(--companion-button-live-fg)",
  );
  uses(".companion-overlay .voice-stop", "color", "var(--red)");
  uses(
    '.companion-overlay .voice-mode[aria-pressed="true"]',
    "color",
    "var(--accent)",
  );
  // Strokes thick enough to read at 14px.
  const stroke = Number(
    rule(".companion-overlay .voice-buttons svg")["stroke-width"],
  );
  assert(stroke >= 1.75 && stroke <= 2, `stroke-width ${stroke}`);
});

Deno.test("companion buttons: no look recolours them (Cutie, Bubbles, Mooey)", async () => {
  const touched =
    /--companion-(button-[\w-]+|bubble|bubble-edge|ink|wire|wire-edge)\s*:/;
  for (const m of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!m[1].includes("data-look-id")) continue;
    assert(!touched.test(m[2]), `${m[1].trim()} keeps the buttons' palette`);
  }
  const bodies = await Deno.readTextFile(
    new URL("app/companion/look-bodies.tsx", ROOT),
  );
  assert(!touched.test(bodies), "look-bodies.tsx keeps the buttons' palette");
});

Deno.test("companion buttons: their foregrounds contrast with their backgrounds in every theme", () => {
  const failures: string[] = [];
  for (const [name, theme] of PALETTES) {
    for (const [what, fg, bg, min] of PAIRS) {
      const r = contrast(color(theme, fg), color(theme, bg));
      if (r < min) {
        failures.push(`${name}: ${what} is ${r.toFixed(2)}:1, needs ${min}:1`);
      }
    }
  }
  assertEquals(failures, []);
});

Deno.test("companion buttons: the rim shows round each disc", () => {
  for (const [name, theme] of PALETTES) {
    const r = contrast(
      color(theme, "var(--companion-button-edge)"),
      color(theme, "var(--companion-button-bg)"),
    );
    assert(r >= 1.8, `${name}: the rim is ${r.toFixed(2)}:1`);
  }
});
