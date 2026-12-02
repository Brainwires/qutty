// The Download Manager (app/downloads-dialog.tsx) against the demo backend's made-up downloads
// (lib/web/downloads-demo.ts: one running, one finished, one whose file was deleted, one failed,
// one cancelled): it opens from + → Web Browser → Downloads, lists every download newest first
// with what each is doing, searches, and "Clear finished" leaves only the running one (Cancel
// ends that too).

import { assert, assertEquals } from "@std/assert";
import { type App, suite, waitFor } from "./harness.ts";
import { pickInSub } from "./launch_helpers.ts";

/** Each row's file name and state, top to bottom. */
const rows = (app: App) =>
  app.eval(() =>
    [...document.querySelectorAll<HTMLElement>("[data-testid=download-row]")]
      .map((el) => [
        el.querySelector("[data-testid=download-name]")!.textContent,
        el.dataset.state,
      ])
  );

/** Open the manager from the `+` menu. */
async function openManager(app: App): Promise<void> {
  await pickInSub(app, "web", "[data-testid=launch-downloads]");
  await waitFor(
    () => app.exists("[data-testid=downloads-dialog]"),
    3000,
    "the Download Manager",
  );
}

suite("downloads", (test) => {
  test("+ → Web Browser → Downloads lists every download, newest first", async (app) => {
    await openManager(app);
    // Opening it looks at the files: the deleted one shows Removed.
    await waitFor(
      async () => (await rows(app)).some(([, state]) => state === "removed"),
      3000,
      "the deleted file noticed",
    );
    assertEquals(await rows(app), [
      ["keynote.mp4", "running"],
      ["report-q3.pdf", "done"],
      ["dataset.zip", "failed"],
      ["installer.dmg", "cancelled"],
      ["old-notes.txt", "removed"],
    ]);
    const status = await app.eval(() =>
      [...document.querySelectorAll("[data-testid=download-status]")].map((
        el,
      ) => el.textContent)
    );
    assert(status[0]!.includes("44 MB of 120 MB"), status[0]!);
    assert(status[0]!.includes("left"), "the time left");
    assertEquals(status[2], "Failed: network error");
    assertEquals(status[4], "Removed");
    // Each row's actions: the finished one opens and shows; the running one pauses.
    const actions = (i: number) =>
      app.eval(
        (n: number) =>
          [
            ...document.querySelectorAll("[data-testid=download-row]")[n]
              .querySelectorAll("button"),
          ].map((b) => b.dataset.testid),
        i,
      );
    assertEquals(await actions(1), [
      "download-open",
      "download-reveal",
      "download-remove",
    ]);
    assert((await actions(0)).includes("download-cancel"));

    // The search finds by name or site; Escape clears it, then closes.
    await app.click("[data-testid=downloads-search]");
    await app.page.keyboard.type("report");
    await waitFor(
      async () => (await rows(app)).length === 1,
      2000,
      "one match",
    );
    await app.press("Escape");
    await waitFor(
      async () => (await rows(app)).length === 5,
      2000,
      "the search cleared",
    );
    await app.press("Escape");
    await waitFor(
      async () => !(await app.exists("[data-testid=downloads-dialog]")),
      2000,
      "closed",
    );
  });

  test("Clear finished leaves only the running download; Cancel ends it", async (app) => {
    await openManager(app);
    await waitFor(
      async () => (await rows(app)).length === 5,
      3000,
      "the downloads",
    );
    // The demo's engine cannot pause; the manager offers Cancel, which ends it.
    assertEquals(
      await app.exists("[data-testid=download-pause]"),
      false,
      "no Pause where the runtime cannot",
    );
    await app.click("[data-testid=downloads-clear]");
    await waitFor(
      async () => (await rows(app)).length === 1,
      2000,
      "only the running one left",
    );
    assertEquals(await rows(app), [["keynote.mp4", "running"]]);
    assertEquals(
      await app.eval(() =>
        document.querySelector<HTMLButtonElement>(
          "[data-testid=downloads-clear]",
        )!.disabled
      ),
      true,
      "nothing more to clear",
    );
    // Cancel it: it is finished now, and Clear finished takes it too.
    await app.click("[data-testid=download-cancel]");
    await waitFor(
      async () => (await rows(app))[0]?.[1] === "cancelled",
      2000,
      "cancelled",
    );
    await app.click("[data-testid=downloads-clear]");
    await waitFor(
      () => app.exists("[data-testid=downloads-empty]"),
      2000,
      "the list empty",
    );
  });
});
