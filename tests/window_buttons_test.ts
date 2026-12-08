import { assertEquals } from "@std/assert";
import { windowButtonPosition } from "../lib/workspace/window-buttons.ts";

Deno.test("windowButtonPosition: centred on a top bar on macOS, macOS's own spot otherwise", () => {
  // Default (38px bar): the 14pt buttons' middle at the bar's middle.
  assertEquals(windowButtonPosition(true, "top", 38), { x: 12, y: 12 });
  // Larger (49px) and Compact (34px).
  assertEquals(windowButtonPosition(true, "top", 49), { x: 12, y: 18 });
  assertEquals(windowButtonPosition(true, "top", 34), { x: 12, y: 10 });
  // Not macOS, the bar elsewhere, junk heights.
  assertEquals(windowButtonPosition(false, "top", 38), null);
  for (const p of ["bottom", "left", "right"]) {
    assertEquals(windowButtonPosition(true, p, 38), null);
  }
  assertEquals(windowButtonPosition(true, "top", NaN), null);
  assertEquals(windowButtonPosition(true, "top", 0), null);
});
