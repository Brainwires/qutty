// The glass card behind the companion over a web page (lib/companion/glass.ts): the card's fill,
// edge, sheen and shadow from the companion's palette (the theme's, or a skin's), and the native
// backdrop under it, off until the runtime reports an active, rounded vibrancy.

import { assert, assertEquals, assertNotEquals } from "@std/assert";
import {
  applyCompanionGlass,
  companionGlass,
  denextAtLeast,
  GLASS_DENEXT,
  glassBackdrop,
  glassCapsOf,
  VIBRANCY_CORNER_RADIUS_CAP,
  VIBRANCY_STATE_CAP,
} from "../lib/companion/glass.ts";
import { DOCK_CARD_RADIUS } from "../lib/companion/dock.ts";
import { type ColorTheme, themeById, THEMES } from "../lib/workspace/themes.ts";
import { effectiveTheme, type SkinManifest } from "../lib/skins/skin.ts";

/** A Denext that passes `state` and `cornerRadius` on. */
const D = "4.25.0";

/** A theme with only the tokens the glass reads. */
function palette(
  scheme: ColorTheme["scheme"],
  panel: string,
  accent: string,
): Pick<ColorTheme, "scheme" | "chrome"> {
  return {
    scheme,
    chrome: {
      ...themeById("sea-glass").chrome,
      "--panel": panel,
      "--accent": accent,
    },
  };
}

Deno.test("glass: no native backdrop until the runtime keeps vibrancy active and rounded", () => {
  // Today's runtimes: vibrancy alone (macOS), KWin's blur (Linux), nothing: the CSS card alone.
  assertEquals(glassBackdrop({ vibrancy: true }, "dark", D), null);
  assertEquals(glassBackdrop({ vibrancy: true }, "light", D), null);
  assertEquals(
    glassBackdrop(
      glassCapsOf({ vibrancy: true, windowBlur: "kwin-x11" }),
      "dark",
      D,
    ),
    null,
  );
  // One of the two flags is not enough.
  assertEquals(
    glassBackdrop({ vibrancy: true, [VIBRANCY_STATE_CAP]: true }, "dark", D),
    null,
  );
  assertEquals(
    glassBackdrop(
      { vibrancy: true, [VIBRANCY_CORNER_RADIUS_CAP]: true },
      "dark",
      D,
    ),
    null,
  );
  // Both, and vibrancy: a heavy material by the theme's scheme, kept active, rounded like the card.
  const both = glassCapsOf({
    vibrancy: true,
    vibrancyState: true,
    vibrancyCornerRadius: true,
    mica: false,
  });
  assertEquals(glassBackdrop(both, "dark", D), {
    backdrop: "vibrancy",
    material: "hud",
    state: "active",
    cornerRadius: DOCK_CARD_RADIUS,
  });
  assertEquals(glassBackdrop(both, "light", D)?.material, "popover");
  // The flags but no vibrancy, or not `true`: none.
  assertEquals(glassBackdrop({ ...both, vibrancy: false }, "dark", D), null);
  assertEquals(
    glassBackdrop({ ...both, [VIBRANCY_STATE_CAP]: "yes" }, "dark", D),
    null,
  );
  assertEquals(glassBackdrop({}, "light", D), null);
  assertEquals(glassBackdrop(null, "dark", D), null);
  // The names Denext gave them.
  assertEquals([VIBRANCY_STATE_CAP, VIBRANCY_CORNER_RADIUS_CAP], [
    "vibrancyState",
    "vibrancyCornerRadius",
  ]);
  assertEquals(glassCapsOf(null), {
    vibrancy: undefined,
    vibrancyState: undefined,
    vibrancyCornerRadius: undefined,
  });
});

Deno.test("glass: no native backdrop with a Denext that drops state and cornerRadius", () => {
  const both = glassCapsOf({
    vibrancy: true,
    vibrancyState: true,
    vibrancyCornerRadius: true,
  });
  // A runtime that can (3.0.0-denext.38 and later) under Denext 4.24: the CSS card alone.
  assertEquals(GLASS_DENEXT, "4.25.0");
  assertEquals(glassBackdrop(both, "dark", "4.24.0"), null);
  assertEquals(glassBackdrop(both, "dark", "4.25.0-rc.1"), null);
  assertEquals(glassBackdrop(both, "dark", "not a version"), null);
  assertEquals(glassBackdrop(both, "dark", "4.25.0")?.material, "hud");
  assertEquals(glassBackdrop(both, "light", "4.26.3")?.material, "popover");
  assertEquals(glassBackdrop(both, "dark", "5.0.0")?.state, "active");
  // The pinned runtime (3.0.0-denext.36) reports neither flag under Denext 4.25: the CSS card.
  assertEquals(
    glassBackdrop(
      glassCapsOf({ vibrancy: true, vibrancyState: false }),
      "dark",
      "4.25.0",
    ),
    null,
  );
});

Deno.test("glass: Denext versions compare by number, a pre-release before its release", () => {
  assert(denextAtLeast("4.25.0", "4.25.0"));
  assert(denextAtLeast("4.25.1", "4.25.0"));
  assert(denextAtLeast("4.30.0", "4.25.0"));
  assert(denextAtLeast("10.0.0", "4.25.0"));
  assert(!denextAtLeast("4.24.9", "4.25.0"));
  assert(!denextAtLeast("4.9.0", "4.25.0"));
  assert(!denextAtLeast("3.99.99", "4.25.0"));
  assert(!denextAtLeast("4.25.0-rc.2", "4.25.0"));
  assert(denextAtLeast("4.26.0-rc.1", "4.25.0"));
  assert(!denextAtLeast("", "4.25.0"));
  assert(!denextAtLeast("4.25", "4.25.0"));
});

Deno.test("glass: the card is the companion's paper with a little of its wire", () => {
  // Light: 10% of the accent in the panel, 74% opaque; the edge nearer the accent.
  const light = companionGlass(palette("light", "#ffffff", "#000000"));
  assertEquals([light.tint, light.edge], [
    "rgba(230, 230, 230, 0.74)",
    "rgba(140, 140, 140, 0.4)",
  ]);
  // Dark: a dark card, 62% opaque, a faint light rim.
  const dark = companionGlass(palette("dark", "#000000", "#ffffff"));
  assertEquals([dark.tint, dark.edge], [
    "rgba(36, 36, 36, 0.62)",
    "rgba(255, 255, 255, 0.22)",
  ]);
  // A sheen from the top and a soft shadow, by scheme.
  for (const g of [light, dark]) {
    assert(g.sheen.startsWith("linear-gradient(180deg"), g.sheen);
    assert(g.shadow.startsWith("inset 0 1px 0 "), g.shadow);
  }
  assertNotEquals(light.shadow, dark.shadow);
  // A token that is not #rrggbb: the companion's own teal on paper.
  assertEquals(
    companionGlass(palette("light", "red", "var(--x)")),
    companionGlass(palette("light", "#ffffff", "#17a08a")),
  );
});

Deno.test("glass: it follows the theme, light and dark, and a skin's colours", () => {
  const tints = new Set<string>();
  for (const theme of THEMES) {
    const g = companionGlass(theme);
    const alpha = theme.scheme === "dark" ? "0.62)" : "0.74)";
    assert(g.tint.startsWith("rgba(") && g.tint.endsWith(alpha), theme.id);
    tints.add(g.tint);
  }
  // Each theme its own.
  assertEquals(tints.size, THEMES.length);
  // A skin that brings a theme (its tokens over its base): the glass takes its accent.
  const skin: SkinManifest = {
    id: "neon",
    name: "Neon",
    author: "",
    version: "",
    description: "",
    theme: { base: "paper", tokens: { "--accent": "#ff00ff" } },
  };
  const user = themeById("sea-glass");
  const skinned = effectiveTheme(user, skin, true);
  assertEquals(skinned.scheme, "light");
  assertNotEquals(companionGlass(skinned), companionGlass(themeById("paper")));
  assertEquals(
    companionGlass(skinned),
    companionGlass(
      palette("light", themeById("paper").chrome["--panel"], "#ff00ff"),
    ),
  );
  // With the skin's colours off: the user's theme.
  assertEquals(
    companionGlass(effectiveTheme(user, skin, false)),
    companionGlass(user),
  );
});

Deno.test("glass: set on the document as custom properties", () => {
  const set: Record<string, string> = {};
  applyCompanionGlass(
    { style: { setProperty: (k, v) => void (set[k] = v) } },
    {
      tint: "rgba(1, 2, 3, 0.5)",
      edge: "rgba(4, 5, 6, 0.35)",
      sheen: "none",
      shadow: "0 1px 2px black",
    },
  );
  assertEquals(set, {
    "--companion-glass": "rgba(1, 2, 3, 0.5)",
    "--companion-glass-edge": "rgba(4, 5, 6, 0.35)",
    "--companion-glass-sheen": "none",
    "--companion-glass-shadow": "0 1px 2px black",
  });
});
