// Unit tests for popup/context menu viewport placement (lib/web/menu-position.ts)
// and context menu foreground contrast & viewport-height CSS invariants (public/styles.css).

import { assert, assertEquals } from "@std/assert";
import { MENU_VIEWPORT_PAD, placePopupMenu } from "../lib/web/menu-position.ts";

Deno.test("placePopupMenu: opens below and right of right-click when room exists", () => {
  const pos = placePopupMenu(
    { x: 200, y: 150 },
    { w: 220, h: 300 },
    "below",
    { w: 1200, h: 800 },
  );
  assertEquals(pos, { left: 200, top: 150 });
});

Deno.test("placePopupMenu: flips above and left of right-click near bottom-right corner", () => {
  // Right-click near bottom-right of a 1200x800 window (like the YouTube comment context menu).
  const pos = placePopupMenu(
    { x: 1120, y: 740 },
    { w: 220, h: 320 },
    "below",
    { w: 1200, h: 800 },
  );
  assertEquals(pos, { left: 900, top: 420 });
  assert(pos.left >= MENU_VIEWPORT_PAD);
  assert(pos.top >= MENU_VIEWPORT_PAD);
  assert(pos.left + 220 <= 1200 - MENU_VIEWPORT_PAD);
  assert(pos.top + 320 <= 800 - MENU_VIEWPORT_PAD);
});

Deno.test("placePopupMenu: clamps inside viewport when menu is taller than space above and below", () => {
  const pos = placePopupMenu(
    { x: 500, y: 300 },
    { w: 220, h: 520 },
    "below",
    { w: 1000, h: 600 },
  );
  assertEquals(pos.top, 600 - 520 - MENU_VIEWPORT_PAD);
  assert(pos.top >= MENU_VIEWPORT_PAD);
  assert(pos.top + 520 <= 600 - MENU_VIEWPORT_PAD);
});

Deno.test("placePopupMenu: submenus open right when room exists and flip left near right edge", () => {
  const right = placePopupMenu(
    { left: 200, top: 100, right: 400, bottom: 130 },
    { w: 200, h: 180 },
    "right",
    { w: 1000, h: 800 },
  );
  assertEquals(right, { left: 400, top: 96 });

  const flipped = placePopupMenu(
    { left: 780, top: 680, right: 980, bottom: 710 },
    { w: 200, h: 180 },
    "right",
    { w: 1000, h: 800 },
  );
  assertEquals(flipped, { left: 580, top: 800 - 180 - MENU_VIEWPORT_PAD });
});

Deno.test("styles.css: .menu-item uses primary --text foreground and .menu.web-menu bounds max-height to viewport", async () => {
  const css = await Deno.readTextFile(
    new URL("../public/styles.css", import.meta.url),
  );
  const itemBlock = /\.menu-item\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert(
    /color:\s*var\(--text\)\s*;/.test(itemBlock),
    ".menu-item should use primary var(--text) for legible context menus",
  );
  const webMenuBlock = /\.menu\.web-menu\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert(
    webMenuBlock.includes("100vh"),
    ".menu.web-menu should bound max-height to the viewport",
  );
  assert(
    !webMenuBlock.includes("560px"),
    ".menu.web-menu must not impose an arbitrary 560px cap that forces scrollbars on tall screens",
  );
  const floatingMenuBlock =
    /\.floating-popup-menu\s+\.menu\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert(
    /box-shadow:\s*none\s*;/.test(floatingMenuBlock),
    "floating OS popup menus must disable CSS box-shadow so macOS WindowServer does not draw an outer alpha-contour halo",
  );
});
