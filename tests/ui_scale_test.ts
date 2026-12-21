// Settings → Appearance → Interface size (lib/workspace/ui-scale.ts): the setting and its
// migration, the scale each size and system text size map to, and the whole-px metrics the CSS
// and the layout code share.

import { assert, assertEquals, assertStrictEquals } from "@std/assert";
import {
  BASE_METRICS,
  DEFAULT_UI_METRICS,
  isUiSize,
  UI_SCALE_RANGE,
  UI_SIZE_SCALE,
  UI_SIZES,
  uiMetrics,
  uiScale,
  uiScaleProperties,
} from "../lib/workspace/ui-scale.ts";
import {
  DEFAULT_SETTINGS,
  initialState,
  reduce,
  sanitizeSettings,
} from "../lib/workspace/store.ts";
import { HEAD_H } from "../lib/workspace/freeform.ts";
import { TILE_BODY_INSET } from "../lib/layout/scale.ts";

const CSS = await Deno.readTextFile(
  new URL("../public/styles.css", import.meta.url),
);

Deno.test("interface size: Default and following the system by default; sanitized", () => {
  assertEquals(UI_SIZES, ["compact", "default", "large", "larger"]);
  assertEquals(DEFAULT_SETTINGS.uiSize, "default");
  assertEquals(DEFAULT_SETTINGS.followSystemTextSize, true);
  assertEquals(sanitizeSettings({ uiSize: "large" }).uiSize, "large");
  assertEquals(sanitizeSettings({ uiSize: "huge" }).uiSize, "default");
  assertEquals(sanitizeSettings({ uiSize: 2 }).uiSize, "default");
  assertEquals(
    sanitizeSettings({ followSystemTextSize: false }).followSystemTextSize,
    false,
  );
  assertEquals(
    sanitizeSettings({ followSystemTextSize: "no" }).followSystemTextSize,
    true,
  );
  assert(isUiSize("compact") && !isUiSize("Compact") && !isUiSize(null));
});

Deno.test("interface size: settings saved before it existed get the new Default", () => {
  // A 0.8 settings object: no uiSize, no followSystemTextSize.
  const old = sanitizeSettings({
    barPosition: "bottom",
    chatTextSize: "large",
    fontSize: 14,
  });
  assertEquals(old.uiSize, "default");
  assertEquals(old.followSystemTextSize, true);
  assertEquals(old.barPosition, "bottom");
  assertEquals(old.chatTextSize, "large");
});

Deno.test("interface size: set through the store", () => {
  let s = initialState();
  assertStrictEquals(reduce(s, { type: "setUiSize", size: "default" }), s);
  s = reduce(s, { type: "setUiSize", size: "larger" });
  assertEquals(s.settings.uiSize, "larger");
  assertStrictEquals(
    reduce(s, { type: "setUiSize", size: "giant" as unknown as "large" }),
    s,
    "an unknown size is ignored",
  );
  // The other sizes are their own.
  assertEquals(s.settings.chatTextSize, DEFAULT_SETTINGS.chatTextSize);
  assertEquals(s.settings.fontSize, DEFAULT_SETTINGS.fontSize);
  assertStrictEquals(
    reduce(s, { type: "setFollowSystemTextSize", on: true }),
    s,
  );
  s = reduce(s, { type: "setFollowSystemTextSize", on: false });
  assertEquals(s.settings.followSystemTextSize, false);
});

Deno.test("uiScale: the size's step, times the system text size when following it", () => {
  assertEquals(UI_SIZE_SCALE, {
    compact: 0.9,
    default: 1,
    large: 1.2,
    larger: 1.4,
  });
  for (const size of UI_SIZES) {
    assertEquals(uiScale(size, false, 1.5), UI_SIZE_SCALE[size]);
    assertEquals(uiScale(size, true, null), UI_SIZE_SCALE[size]);
    assertEquals(uiScale(size, true, 1), UI_SIZE_SCALE[size]);
  }
  // macOS XXL (21/17) at Default: the system's change counts for half.
  assertEquals(uiScale("default", true, 21 / 17), 1.118);
  // Smaller system text shrinks it, down to the floor.
  assertEquals(uiScale("default", true, 0.8), 0.9);
  assertEquals(uiScale("compact", true, 0.5), UI_SCALE_RANGE.min);
  // The ceiling.
  assertEquals(uiScale("larger", true, 4), UI_SCALE_RANGE.max);
  // Junk system scales count as the default.
  for (const v of [NaN, -1, 0, Infinity]) {
    assertEquals(uiScale("large", true, v), 1.2);
  }
});

Deno.test("uiMetrics: whole px, Default matches styles.css", () => {
  assertEquals(uiMetrics(1), { scale: 1, ...BASE_METRICS });
  assertEquals(uiMetrics(1), { scale: 1, headH: 32, barH: 38, barW: 216 });
  assertEquals(DEFAULT_UI_METRICS, {
    scale: 1,
    headH: 32,
    barH: 38,
    barW: 216,
  });
  assertEquals(uiMetrics(0.9).headH, 29);
  assertEquals(uiMetrics(1.2).headH, 38);
  assertEquals(uiMetrics(1.4).headH, 45);
  assertEquals(uiMetrics(NaN), uiMetrics(1));
  assertEquals(uiScaleProperties(DEFAULT_UI_METRICS), {
    "--ui-scale": "1",
    "--tile-head-h": "32px",
    "--bar-h": "38px",
    "--bar-w": "216px",
  });
  // The geometry's defaults are the Default size's.
  assertEquals(HEAD_H, 32);
  assertEquals(TILE_BODY_INSET, { w: 2, h: 34 });
});

Deno.test("styles.css: the first paint is the Default size, and the chrome follows --ui-scale", () => {
  const root = CSS.match(/:root\s*\{([^}]*)\}/)![1];
  for (const [k, v] of Object.entries(uiScaleProperties(DEFAULT_UI_METRICS))) {
    assert(root.includes(`${k}: ${v};`), `:root ${k}: ${v}`);
  }
  const rule = (sel: string) => {
    const i = CSS.indexOf(`\n${sel} {`);
    assert(i >= 0, sel);
    return CSS.slice(i, CSS.indexOf("}", i));
  };
  assert(rule(".tile-head").includes("height: var(--tile-head-h);"));
  assert(rule(".tile-catcher").includes("inset: var(--tile-head-h) 0 0;"));
  for (const sel of [".chip", ".bar-btn", ".menu-item", ".tile-head"]) {
    assert(rule(sel).includes("var(--ui-scale)"), `${sel} follows --ui-scale`);
  }
  assert(
    CSS.includes("svg.web-icon) {\n  zoom: var(--ui-scale);"),
    "WebIcon SVGs scale with --ui-scale",
  );
});

Deno.test("styles.css: tool tiles, dialogs, and chrome scale font sizes with --ui-scale", () => {
  // Every tool tile body & modal must respond to Settings → Appearance → Interface size
  // (`--ui-scale`), never hardcoding raw px font sizes.
  for (
    const sel of [
      ".denext-tile-body",
      ".denext-tab,",
      ".tests-tile-body",
      ".api-tile",
      ".db-tile",
      ".ctr-tile",
      ".jup-tile",
      ".cs-modal",
      ".frw-modal",
    ]
  ) {
    const idx = CSS.indexOf(sel);
    assert(idx >= 0, `expected selector ${sel} in public/styles.css`);
    const block = CSS.slice(idx, CSS.indexOf("}", idx));
    if (block.includes("font-size:")) {
      assert(
        block.includes("var(--ui-scale)"),
        `${sel} font-size must scale with --ui-scale`,
      );
    }
  }

  // Regression guard: only SVG-viewBox companion glyphs and fixed avatar circles may use raw px
  // font sizes in public/styles.css.
  const ALLOWED_RAW_PX = [
    ".companion-overlay .companion-avatar .companion-exclaim",
    ".companion-overlay .companion-avatar .companion-zs text",
    ".agent-head-avatar.is-big",
  ];
  const violations: string[] = [];
  const lines = CSS.split("\n");
  let curSel = "";
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.includes("{") && !l.trimStart().startsWith("/*")) {
      curSel = l.split("{")[0].trim();
    }
    const allowed = ALLOWED_RAW_PX.some((s) => curSel.includes(s));
    if (
      !allowed &&
      /^\s*font-size\s*:\s*[\d.]+px\b/.test(l)
    ) {
      violations.push(`L${i + 1} (${curSel}): ${l.trim()}`);
    }
    if (l.includes("}")) curSel = "";
  }
  assertEquals(
    violations,
    [],
    `Found unscaled font-size px rules:\n${violations.slice(0, 20).join("\n")}`,
  );
});
