// The app tour (app/tour.tsx, lib/tour/): Settings → General → Take the tour starts it, → and
// Enter step through it, ← goes back, Esc ends it (and it counts as seen), a step that needs the
// `+` menu opens it and closes it after, and the welcome tour starts by itself on a fresh profile
// (`?tour=auto`: every other case opens on a fresh profile too, and the tour stays out of those)
// but not where settings were saved before.

import { assert, assertEquals } from "@std/assert";
import { SETTINGS_STORAGE_KEY } from "../../lib/workspace/store.ts";
import { type App, suite, waitFor } from "./harness.ts";

/** The step showing (`""` while one is being got ready), or `null` with no tour. */
const stepShown = (app: App) =>
  app.eval(() => {
    const el = document.querySelector<HTMLElement>("[data-testid=tour]");
    if (!el) return null;
    return el.dataset.state === "showing" ? el.dataset.step ?? "" : "";
  });

async function waitStep(app: App, id: string): Promise<void> {
  await waitFor(
    async () => (await stepShown(app)) === id,
    5000,
    `the tour's "${id}" step`,
  );
}

async function waitNoTour(app: App): Promise<void> {
  await waitFor(
    async () => !(await app.exists("[data-testid=tour]")),
    3000,
    "the tour to end",
  );
}

/** Start the tour from Settings → General → Take the tour. */
async function startFromSettings(app: App): Promise<void> {
  await app.openSettings("general");
  await app.click("[data-testid=settings-take-tour]");
  await waitStep(app, "welcome");
}

suite("tour", (test) => {
  test("launcher: Settings → General → Take the tour shows the welcome card", async (app) => {
    await startFromSettings(app);
    // Settings closed for it; the card is a dialog named by its title, and has the keyboard.
    assert(!(await app.exists("[data-testid=settings-panel]")));
    assertEquals(
      await app.attr("[data-testid=tour-tooltip]", "role"),
      "dialog",
    );
    assertEquals(
      await app.eval(() =>
        document.getElementById(
          document.querySelector("[data-testid=tour-tooltip]")!
            .getAttribute("aria-labelledby")!,
        )?.textContent
      ),
      "Welcome to Qutty",
    );
    assertEquals(
      await app.eval(() =>
        (document.activeElement as HTMLElement | null)?.dataset.testid
      ),
      "tour-next",
    );
    // The welcome card has no target: in the middle, no spotlight.
    assertEquals(
      await app.attr("[data-testid=tour-tooltip]", "data-placement"),
      "center",
    );
    assert(!(await app.exists("[data-testid=tour-spotlight]")));
    app.assertNoErrors();
  });

  test("keys: → and Enter step through; the + menu step opens the menu, then closes it", async (app) => {
    await startFromSettings(app);
    assert(!(await app.exists("[data-testid=launch-menu]")));
    await app.press("ArrowRight");
    await waitStep(app, "launch");
    // The step opened the + menu to show what is inside, and points at it.
    assert(await app.exists("[data-testid=launch-menu]"), "the + menu is open");
    // The spotlight rings it (4px out), once the menu's opening animation is over.
    await waitFor(
      async () => {
        const menu = await app.rectOf("[data-testid=launch-menu]");
        const spot = await app.rectOf("[data-testid=tour-spotlight]");
        return !!menu && !!spot && Math.abs(spot.x - (menu.x - 4)) <= 2 &&
          Math.abs(spot.y - (menu.y - 4)) <= 2 &&
          Math.abs(spot.width - (menu.width + 8)) <= 2;
      },
      3000,
      "the spotlight round the + menu",
    );
    // Enter goes on; leaving the step closes the menu again.
    await app.press("Enter");
    await waitStep(app, "chips");
    await waitFor(
      async () => !(await app.exists("[data-testid=launch-menu]")),
      2000,
      "the + menu closed after its step",
    );
    // ← goes back to it (and opens the menu again).
    await app.press("ArrowLeft");
    await waitStep(app, "launch");
    assert(await app.exists("[data-testid=launch-menu]"));
    // The tour's keys never reach the terminal or the menu: no tile was opened.
    assertEquals((await app.chips()).length, 1);
    app.assertNoErrors();
  });

  test("Esc ends the tour, takes its state back, and it counts as seen", async (app) => {
    await startFromSettings(app);
    await app.press("ArrowRight");
    await waitStep(app, "launch");
    await app.press("Escape");
    await waitNoTour(app);
    await waitFor(
      async () => !(await app.exists("[data-testid=launch-menu]")),
      2000,
      "the + menu closed with the tour",
    );
    await waitFor(
      async () => (await app.settings()).toursSeen?.includes("welcome"),
      2000,
      "the tour marked seen in the settings",
    );
    // The keys are the workspace's again: → starts nothing.
    await app.press("ArrowRight");
    assertEquals(await stepShown(app), null);
    app.assertNoErrors();
  });

  test("Back and Done: the card's own buttons", async (app) => {
    await startFromSettings(app);
    await app.click("[data-testid=tour-next]");
    await waitStep(app, "launch");
    await app.click("[data-testid=tour-back]");
    await waitStep(app, "welcome");
    await app.click("[data-testid=tour-close]");
    await waitNoTour(app);
    app.assertNoErrors();
  });

  test(
    "auto-start: the welcome tour starts by itself on a fresh profile",
    async (app) => {
      await waitStep(app, "welcome");
      await app.press("Escape");
      await waitNoTour(app);
      // Once: not again after a reload (settings saved, the tour seen).
      await app.reload();
      await new Promise((r) => setTimeout(r, 1500));
      assertEquals(await stepShown(app), null);
      app.assertNoErrors();
    },
    { query: "tour=auto" },
  );

  test("auto-start: not where settings were saved before (an upgrade)", async (app) => {
    // This page saved its settings (as every launch does); a page opened after it is an
    // existing user's, even one that asks for the auto-start.
    await waitFor(
      () =>
        app.eval(
          (k: string) => localStorage.getItem(k) !== null,
          SETTINGS_STORAGE_KEY,
        ),
      3000,
      "the settings saved",
    );
    const peer = await app.openPeer("tour=auto");
    try {
      await new Promise((r) => setTimeout(r, 1500));
      assertEquals(await stepShown(peer), null);
      assertEquals((await peer.settings()).toursSeen ?? [], []);
      peer.assertNoErrors();
    } finally {
      await peer.page.close();
    }
  });
});
