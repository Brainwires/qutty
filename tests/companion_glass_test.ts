// The blur behind the companion over a web page (lib/companion/glass.ts): which native backdrop
// this system gets, and the companion's tint over it, from its palette (the theme's, or a skin's).

import { assert, assertEquals, assertNotEquals } from "@std/assert";
import {
  applyCompanionGlass,
  companionGlass,
  glassBackdrop,
} from "../lib/companion/glass.ts";
import { type ColorTheme, themeById, THEMES } from "../lib/workspace/themes.ts";
import { effectiveTheme, type SkinManifest } from "../lib/skins/skin.ts";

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

Deno.test("glass: vibrancy on macOS, KWin's blur on Linux, none elsewhere", () => {
  // macOS: a heavy material, by the theme's scheme.
  assertEquals(glassBackdrop({ vibrancy: true }, "dark"), {
    backdrop: "vibrancy",
    material: "hud",
  });
  assertEquals(glassBackdrop({ vibrancy: true }, "light"), {
    backdrop: "vibrancy",
    material: "popover",
  });
  // Linux with KWin's Blur effect, on X11 or Wayland.
  for (const blur of ["kwin-x11", "kwin-wayland"]) {
    assertEquals(
      glassBackdrop({ vibrancy: false, windowBlur: blur }, "dark"),
      { backdrop: "acrylic" },
    );
  }
  // Another compositor, KWin with the effect off, an old runtime, Windows, the browser demo.
  assertEquals(
    glassBackdrop({ vibrancy: false, windowBlur: null }, "dark"),
    null,
  );
  assertEquals(
    glassBackdrop({ vibrancy: false, windowBlur: "unknown" }, "light"),
    null,
  );
  assertEquals(glassBackdrop({}, "light"), null);
  assertEquals(glassBackdrop(null, "dark"), null);
});

Deno.test("glass: the tint is the companion's paper with a little of its wire", () => {
  // Light: 12% of the accent in the panel, half see-through; the edge nearer the accent.
  assertEquals(companionGlass(palette("light", "#ffffff", "#000000")), {
    tint: "rgba(224, 224, 224, 0.5)",
    edge: "rgba(140, 140, 140, 0.35)",
  });
  // Dark: a little more of both.
  assertEquals(companionGlass(palette("dark", "#000000", "#ffffff")), {
    tint: "rgba(41, 41, 41, 0.55)",
    edge: "rgba(128, 128, 128, 0.45)",
  });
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
    const alpha = theme.scheme === "dark" ? "0.55)" : "0.5)";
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
    { tint: "rgba(1, 2, 3, 0.5)", edge: "rgba(4, 5, 6, 0.35)" },
  );
  assertEquals(set, {
    "--companion-glass": "rgba(1, 2, 3, 0.5)",
    "--companion-glass-edge": "rgba(4, 5, 6, 0.35)",
  });
});
