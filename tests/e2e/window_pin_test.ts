// Window → Always on Top (lib/workspace/pin.ts, app/use-window-pin.ts): the layout menu's item
// toggles it, the bar shows a pin glyph (`[data-part="pin"]`) while it is on, and the state is the
// workspace's across a reload. The demo has no window to put on top: under test its session takes
// the call and `__e2e.windowCalls` records it (`pin:on`, `pin:off`).

import { assert, assertEquals } from "@std/assert";
import { type App, suite, waitFor } from "./harness.ts";

const windowCalls = (app: App) =>
  app.eval(() => [
    ...(globalThis as unknown as { __e2e: { windowCalls: string[] } }).__e2e
      .windowCalls,
  ]);

/** Open the layout menu and read Always on Top's check (`null`: no item). */
async function pinChecked(app: App): Promise<string | null> {
  await app.click("[data-testid=bar-pattern]");
  await waitFor(
    () => app.exists("[data-testid=pin-item]"),
    2000,
    "Always on Top in the layout menu",
  );
  const checked = await app.attr("[data-testid=pin-item]", "aria-checked");
  await app.press("Escape");
  await waitFor(
    async () => !(await app.exists("[data-testid=pattern-menu]")),
    2000,
    "the layout menu closed",
  );
  return checked;
}

/** Pick Always on Top in the layout menu. */
async function togglePin(app: App): Promise<void> {
  await app.click("[data-testid=bar-pattern]");
  await waitFor(
    () => app.exists("[data-testid=pin-item]"),
    2000,
    "Always on Top in the layout menu",
  );
  await app.click("[data-testid=pin-item]");
}

suite("window pin", (test) => {
  test("Always on Top: the menu's check and the bar's pin follow the toggle", async (app) => {
    assertEquals(await pinChecked(app), "false");
    assert(!(await app.exists("[data-testid=bar-pin]")), "no pin while off");

    await togglePin(app);
    await waitFor(
      () => app.exists("[data-testid=bar-pin]"),
      2000,
      "the pin glyph",
    );
    assertEquals(await windowCalls(app), ["pin:on"]);
    assertEquals(await app.attr("[data-testid=bar-pin]", "data-part"), "pin");
    assertEquals(await pinChecked(app), "true");

    // The glyph turns it off.
    await app.click("[data-testid=bar-pin]");
    await waitFor(
      async () => !(await app.exists("[data-testid=bar-pin]")),
      2000,
      "the pin glyph gone",
    );
    assertEquals(await windowCalls(app), ["pin:on", "pin:off"]);
    assertEquals(await pinChecked(app), "false");
  });

  test("Always on Top: the workspace keeps it across a reload", async (app) => {
    await togglePin(app);
    await waitFor(
      () => app.exists("[data-testid=bar-pin]"),
      2000,
      "the pin glyph",
    );
    await app.reload();
    // Applied again once the window has joined its workspace.
    await waitFor(
      () => app.exists("[data-testid=bar-pin]"),
      5000,
      "the pin glyph after the reload",
    );
    assertEquals(await windowCalls(app), ["pin:on"]);
    assertEquals(await pinChecked(app), "true");

    // Off is kept too.
    await app.click("[data-testid=bar-pin]");
    await waitFor(
      async () => !(await app.exists("[data-testid=bar-pin]")),
      2000,
      "the pin glyph gone",
    );
    await app.reload();
    assertEquals(await pinChecked(app), "false");
    assert(!(await app.exists("[data-testid=bar-pin]")));
    assertEquals(await windowCalls(app), []);
  });
});
