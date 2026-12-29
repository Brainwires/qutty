import {
  assert,
  assertEquals,
  assertFalse,
  assertStringIncludes,
} from "@std/assert";
import { MOODS } from "../lib/companion/face-machine.ts";
import {
  COLLAR_COLORS,
  defaultAppearanceForLook,
  EYE_COLORS,
  getHumanArchetype,
  GLASSES_COLORS,
  HAIR_COLORS,
  HAT_COLORS,
  HUMAN_ARCHETYPES,
  HUMAN_EARRINGS,
  HUMAN_EYE_SHAPES,
  HUMAN_FACIAL_HAIR,
  HUMAN_GLASSES,
  HUMAN_HAIR_STYLES,
  HUMAN_HATS,
  HUMAN_HEAD_SHAPES,
  HUMAN_NOSE_SHAPES,
  type HumanAppearance,
  isHumanLookId,
  mergeHumanAppearance,
  randomHumanAppearance,
  renderHumanSvgString,
  sanitizeHumanAppearance,
  SKIN_COLORS,
} from "../lib/companion/human-faces.ts";

const HEX_RE = /^#[0-9a-f]{6}$/;

Deno.test("25 human archetypes exist with unique human-01..human-25 IDs and unique names", () => {
  assertEquals(HUMAN_ARCHETYPES.length, 25);

  const ids = new Set<string>();
  const names = new Set<string>();

  for (let i = 0; i < 25; i++) {
    const expectedId = `human-${String(i + 1).padStart(2, "0")}`;
    const arch = HUMAN_ARCHETYPES[i];
    assertEquals(arch.id, expectedId);
    assert(isHumanLookId(arch.id));
    assertEquals(getHumanArchetype(arch.id), arch);
    assert(arch.name.trim().length > 0);
    assert(arch.tagline.trim().length > 0);
    assert(HEX_RE.test(arch.tint), `Invalid tint hex on ${arch.id}`);
    assertEquals(arch.appearance.archetypeId, arch.id);
    assertEquals(sanitizeHumanAppearance(arch.appearance), arch.appearance);

    ids.add(arch.id);
    names.add(arch.name);
  }

  assertEquals(ids.size, 25);
  assertEquals(names.size, 25);
  assertFalse(isHumanLookId("cutie"));
  assertFalse(isHumanLookId("human-00"));
  assertFalse(isHumanLookId("human-26"));
  assertEquals(getHumanArchetype("not-a-human"), undefined);
});

Deno.test("every trait option across all categories is represented across the 25 archetypes", () => {
  const headShapes = new Set(
    HUMAN_ARCHETYPES.map((a) => a.appearance.headShape),
  );
  const noseShapes = new Set(
    HUMAN_ARCHETYPES.map((a) => a.appearance.noseShape),
  );
  const eyeShapes = new Set(HUMAN_ARCHETYPES.map((a) => a.appearance.eyeShape));
  const hairStyles = new Set(
    HUMAN_ARCHETYPES.map((a) => a.appearance.hairStyle),
  );
  const glasses = new Set(HUMAN_ARCHETYPES.map((a) => a.appearance.glasses));
  const hats = new Set(HUMAN_ARCHETYPES.map((a) => a.appearance.hat));
  const facialHair = new Set(
    HUMAN_ARCHETYPES.map((a) => a.appearance.facialHair),
  );
  const earrings = new Set(HUMAN_ARCHETYPES.map((a) => a.appearance.earrings));
  const freckles = new Set(HUMAN_ARCHETYPES.map((a) => a.appearance.freckles));

  for (const v of HUMAN_HEAD_SHAPES) {
    assert(headShapes.has(v), `Missing headShape "${v}" in archetypes`);
  }
  for (const v of HUMAN_NOSE_SHAPES) {
    assert(noseShapes.has(v), `Missing noseShape "${v}" in archetypes`);
  }
  for (const v of HUMAN_EYE_SHAPES) {
    assert(eyeShapes.has(v), `Missing eyeShape "${v}" in archetypes`);
  }
  for (const v of HUMAN_HAIR_STYLES) {
    assert(hairStyles.has(v), `Missing hairStyle "${v}" in archetypes`);
  }
  for (const v of HUMAN_GLASSES) {
    assert(glasses.has(v), `Missing glasses "${v}" in archetypes`);
  }
  for (const v of HUMAN_HATS) {
    assert(hats.has(v), `Missing hat "${v}" in archetypes`);
  }
  for (const v of HUMAN_FACIAL_HAIR) {
    assert(facialHair.has(v), `Missing facialHair "${v}" in archetypes`);
  }
  for (const v of HUMAN_EARRINGS) {
    assert(earrings.has(v), `Missing earrings "${v}" in archetypes`);
  }
  assert(freckles.has(true), "Expected at least one archetype with freckles");
  assert(
    freckles.has(false),
    "Expected at least one archetype without freckles",
  );
});

Deno.test("curated color palettes contain valid hex colors", () => {
  assertEquals(SKIN_COLORS.length, 10);
  assertEquals(HAIR_COLORS.length, 10);
  assertEquals(EYE_COLORS.length, 8);
  assert(GLASSES_COLORS.length >= 6);
  assert(HAT_COLORS.length >= 6);
  assert(COLLAR_COLORS.length >= 6);

  for (
    const palette of [
      SKIN_COLORS,
      HAIR_COLORS,
      EYE_COLORS,
      GLASSES_COLORS,
      HAT_COLORS,
      COLLAR_COLORS,
    ]
  ) {
    for (const sw of palette) {
      assert(sw.id.length > 0);
      assert(sw.label.length > 0);
      assert(HEX_RE.test(sw.hex), `Invalid swatch hex: ${sw.hex}`);
    }
  }
});

Deno.test("sanitizeHumanAppearance validates, normalizes, and preserves fallback defaults", () => {
  const fallback = defaultAppearanceForLook("human-05");
  assertEquals(fallback.archetypeId, "human-05");
  assertEquals(defaultAppearanceForLook("unknown").archetypeId, "human-01");

  // Non-object returns fallback copy
  assertEquals(sanitizeHumanAppearance(null, fallback), fallback);
  assertEquals(sanitizeHumanAppearance("bad", fallback), fallback);
  assertEquals(sanitizeHumanAppearance([], fallback), fallback);

  // Valid input + shorthand/uppercase hex normalization
  const valid = sanitizeHumanAppearance(
    {
      archetypeId: "human-12",
      headShape: "diamond",
      skinColor: "#ABC",
      hairStyle: "pompadour",
      hairColor: "#112233",
      eyeShape: "wide",
      eyeColor: "#445566",
      noseShape: "button",
      glasses: "aviator",
      glassesColor: "#FFFFFF",
      hat: "fedora",
      hatColor: "#000",
      facialHair: "goatee",
      freckles: true,
      earrings: "hoops",
      collarColor: "#22AA88",
    },
    fallback,
  );
  assertEquals(valid.archetypeId, "human-12");
  assertEquals(valid.skinColor, "#aabbcc");
  assertEquals(valid.hatColor, "#000000");
  assertEquals(valid.glassesColor, "#ffffff");
  assertEquals(valid.collarColor, "#22aa88");
  assertEquals(valid.freckles, true);

  // Invalid enums and invalid colors fall back cleanly
  const bad = sanitizeHumanAppearance(
    {
      archetypeId: "not-real",
      headShape: "triangle",
      skinColor: "javascript:alert(1)",
      hairStyle: "mohawk-invalid",
      hairColor: "#gggggg",
      eyeShape: "laser",
      eyeColor: "red",
      noseShape: "clown",
      glasses: "monocle",
      glassesColor: "url(evil)",
      hat: "spaceship",
      hatColor: "123456",
      facialHair: "wizard",
      freckles: "yes",
      earrings: "dangles",
      collarColor: "#12345",
    },
    fallback,
  );
  assertEquals(bad, fallback);

  // mergeHumanAppearance patches selectively and sanitizes
  const merged = mergeHumanAppearance(fallback, {
    glasses: "sunglasses",
    hat: "crown",
    skinColor: "#123456",
  });
  assertEquals(merged.glasses, "sunglasses");
  assertEquals(merged.hat, "crown");
  assertEquals(merged.skinColor, "#123456");
  assertEquals(merged.hairStyle, fallback.hairStyle);
});

Deno.test("randomHumanAppearance produces valid sanitized appearances", () => {
  const a1 = randomHumanAppearance(42);
  const a2 = randomHumanAppearance(42);
  const a3 = randomHumanAppearance(1337);

  assertEquals(a1, a2);
  assertEquals(sanitizeHumanAppearance(a1), a1);
  assertEquals(sanitizeHumanAppearance(a3), a3);

  // Check across multiple seeds that traits vary
  const seenHair = new Set<string>();
  const seenHead = new Set<string>();
  for (let seed = 1; seed <= 30; seed++) {
    const r = randomHumanAppearance(seed);
    assertEquals(sanitizeHumanAppearance(r), r);
    seenHair.add(r.hairStyle);
    seenHead.add(r.headShape);
  }
  assert(seenHair.size >= 5, "Expected varied hair styles across seeds");
  assert(seenHead.size >= 4, "Expected varied head shapes across seeds");
});

Deno.test("renderHumanSvgString outputs valid script-free SVG with traits, colors, and moods", () => {
  const appearance: HumanAppearance = {
    archetypeId: "human-04",
    headShape: "diamond",
    skinColor: "#edc09e",
    hairStyle: "pompadour",
    hairColor: "#2a436e",
    eyeShape: "almond",
    eyeColor: "#2b7e5c",
    noseShape: "aquiline",
    glasses: "cat-eye",
    glassesColor: "#9e2e3c",
    hat: "headset",
    hatColor: "#2b323d",
    facialHair: "full-beard",
    freckles: true,
    earrings: "hoops",
    collarColor: "#c75d4f",
  };

  const svg = renderHumanSvgString(appearance, "excited");
  assert(svg.startsWith("<svg "));
  assert(svg.endsWith("</svg>"));
  assertFalse(svg.toLowerCase().includes("<script"));
  assertStringIncludes(svg, 'viewBox="49 33 62 74"');
  assertStringIncludes(svg, 'data-glasses="cat-eye"');
  assertStringIncludes(svg, 'data-hat="headset"');
  assertStringIncludes(svg, 'data-facial-hair="full-beard"');
  assertStringIncludes(svg, 'data-earrings="hoops"');
  assertStringIncludes(svg, 'class="hf-freckles"');
  assertStringIncludes(svg, "#edc09e");
  assertStringIncludes(svg, "#2a436e");
  assertStringIncludes(svg, "#2b7e5c");
  assertStringIncludes(svg, "#9e2e3c");
  assertStringIncludes(svg, "#c75d4f");

  // Verify every mood and every glasses/hat variant renders cleanly without script tags
  for (const mood of [...MOODS, "hot", "unknown-mood"]) {
    const mSvg = renderHumanSvgString(appearance, mood);
    assert(mSvg.startsWith("<svg ") && mSvg.endsWith("</svg>"));
    assertFalse(mSvg.toLowerCase().includes("<script"));
  }
  for (const g of HUMAN_GLASSES) {
    const gSvg = renderHumanSvgString({ ...appearance, glasses: g });
    if (g === "none") {
      assertFalse(gSvg.includes("hf-glasses"));
    } else {
      assertStringIncludes(gSvg, `data-glasses="${g}"`);
    }
  }
  for (const h of HUMAN_HATS) {
    const hSvg = renderHumanSvgString({ ...appearance, hat: h });
    if (h === "none") {
      assertFalse(hSvg.includes("hf-hat"));
    } else {
      assertStringIncludes(hSvg, `data-hat="${h}"`);
    }
  }
  for (const hs of HUMAN_HAIR_STYLES) {
    const hsSvg = renderHumanSvgString({ ...appearance, hairStyle: hs });
    assert(hsSvg.startsWith("<svg ") && hsSvg.endsWith("</svg>"));
  }
});
