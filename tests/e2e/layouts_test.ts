// Saved layouts and Settings → Startup against the demo backend: the window saved as a layout
// (the layout menu's Save Layout…, the in-app stand-in for Window → Save Layout…) and opened again
// (the demo has one window, so the layout takes its place): the same tile kinds in the same
// places; the built-in "Code + browse + terminal" (maximized, web top-left, terminal top-right,
// a Coding tile across the bottom 30%, its folder asked the first time); and a quit and relaunch
// (`?relaunch=1`: the demo's reload stands for one) restoring the web tiles at their pages, or
// opening one empty window when Settings → Startup says so.

import { assert, assertEquals } from "@std/assert";
import { type App, suite, waitFor } from "./harness.ts";
import { tileSel } from "./ssh_helpers.ts";
import { frameSrc, openPageA, withPages } from "./web_helpers.ts";
import {
  CODE_BROWSE_TERMINAL,
  fracToRect,
} from "../../lib/workspace/arrangement.ts";
import type { Rect } from "../../lib/layout/mod.ts";

/** Whether `a` and `b` are the same rect within `tol` px on every side. */
function near(a: Rect, b: Rect, tol = 2): boolean {
  return Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol &&
    Math.abs(a.w - b.w) <= tol && Math.abs(a.h - b.h) <= tol;
}

function assertNear(a: Rect, b: Rect, what: string): void {
  assert(
    near(a, b),
    `${what}: ${JSON.stringify(a)} is not ${JSON.stringify(b)}`,
  );
}

/** Open the bar's layout menu (its Layouts section is the in-app Window menu's layout items). */
async function openLayoutMenu(app: App): Promise<void> {
  if (!(await app.exists("[data-testid=layouts-menu]"))) {
    await app.click("[data-testid=bar-pattern]");
  }
  await waitFor(
    () => app.exists("[data-testid=layouts-menu]"),
    2000,
    "the layouts menu",
  );
}

/** Save Layout… under `name`. */
async function saveLayout(app: App, name: string): Promise<void> {
  await openLayoutMenu(app);
  await app.click("[data-testid=layout-save]");
  await waitFor(
    () => app.exists("[data-testid=save-layout-name]"),
    2000,
    "the name question",
  );
  await app.eval((v: string) => {
    const el = document.querySelector<HTMLInputElement>(
      "[data-testid=save-layout-name]",
    )!;
    el.value = v;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, name);
  await app.click("[data-testid=save-layout-save]");
  await waitFor(
    async () => !(await app.exists("[data-testid=save-layout-name]")),
    3000,
    "the name question to close",
  );
}

/** Open Layout: <name> from the layout menu. */
async function openLayout(app: App, name: string): Promise<void> {
  await openLayoutMenu(app);
  const id = await waitFor(
    () =>
      app.eval(
        (n: string) =>
          [...document.querySelectorAll<HTMLElement>(
            "[data-testid=layout-open]",
          )].find((el) => el.textContent?.includes(n))?.dataset.layout ?? null,
        name,
      ),
    3000,
    `"${name}" in the layouts menu`,
  );
  await app.click(`[data-testid=layout-open][data-layout="${id}"]`);
}

/** The shown tiles: web tiles, Coding tiles and the rest (terminals). */
function tileKinds(app: App) {
  return app.eval(() => {
    const out = {
      web: [] as string[],
      coding: [] as string[],
      terminal: [] as string[],
    };
    for (
      const el of document.querySelectorAll<HTMLElement>(
        "[data-testid=tile][data-phase=shown]",
      )
    ) {
      const id = el.dataset.id!;
      if (el.dataset.web === "true") out.web.push(id);
      else if (el.dataset.agentTile === "true") out.coding.push(id);
      else out.terminal.push(id);
    }
    return out;
  });
}

const windowCalls = (app: App) =>
  app.eval(() => [
    ...(globalThis as unknown as { __e2e: { windowCalls: string[] } }).__e2e
      .windowCalls,
  ]);

suite("layouts", (test) => {
  test("layouts: the window saved as a layout opens with the same tiles in the same places", async (app) => {
    await withPages(async (pages) => {
      const { term, web, url } = await openPageA(app, pages);
      const before = await app.tileRects();
      await saveLayout(app, "Two up");

      await openLayout(app, "Two up");
      await waitFor(
        async () => {
          const k = await tileKinds(app);
          return k.web.length === 1 && k.terminal.length === 1 &&
            !k.web.includes(web) && !k.terminal.includes(term);
        },
        5000,
        "the layout's new web tile and terminal",
      );
      const kinds = await tileKinds(app);
      const [web2, term2] = [kinds.web[0], kinds.terminal[0]];
      assertEquals(kinds.coding, []);
      // The web tile opens at the saved page; the terminal gets a shell.
      await waitFor(async () => (await frameSrc(app, web2)) === url, 5000, url);
      await app.waitForPrompt(term2);
      // A layout opens in the free-form view, each tile where it was.
      assertEquals(
        await app.attr("[data-testid=bar-pattern]", "data-view"),
        "freeform",
      );
      const after = await app.tileRects();
      assertNear(after[web2], before[web], "the web tile");
      assertNear(after[term2], before[term], "the terminal");
      // It was saved as a window with a size (the demo's page is never maximized).
      const saved = await app.eval(() =>
        JSON.parse(localStorage.getItem("qutty.demo.layouts.v1") ?? "null")
      );
      assertEquals(saved.layouts.length, 1);
      assertEquals(saved.layouts[0].name, "Two up");
      assertEquals(saved.layouts[0].window.maximized, false);
      assertEquals(
        saved.layouts[0].tiles.map((t: { kind: string }) => t.kind).sort(),
        ["terminal", "web"],
      );
      assertEquals(
        saved.layouts[0].tiles.find((t: { kind: string }) => t.kind === "web")
          .url,
        url,
      );
    });
  });

  test("layouts: Code + browse + terminal: maximized, web and terminal on top, Coding across the bottom", async (app) => {
    await openLayout(app, CODE_BROWSE_TERMINAL.name);
    // No Coding folder used yet: the folder question, and the tile takes its place.
    await waitFor(
      () => app.exists("[data-testid=agent-launch-cwd]"),
      5000,
      "the folder question",
    );
    await app.eval(() => {
      const el = document.querySelector<HTMLInputElement>(
        "[data-testid=agent-launch-cwd]",
      )!;
      el.value = "~/project";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await app.click("[data-testid=agent-launch-open]");
    await waitFor(
      async () => {
        const k = await tileKinds(app);
        return k.web.length === 1 && k.terminal.length === 1 &&
          k.coding.length === 1;
      },
      5000,
      "a web tile, a terminal and a Coding tile",
    );
    assert(
      (await windowCalls(app)).includes("maximize"),
      "the window maximized",
    );
    const kinds = await tileKinds(app);
    const bounds = await app.clusterBounds();
    const gap = (await app.settings()).layout.gap;
    const [webAt, termAt, codeAt] = CODE_BROWSE_TERMINAL.tiles.map((t) =>
      fracToRect(t.rect, bounds, gap)
    );
    // Wait for the newly spawned tiles' CSS enter-scale animation to settle before reading rects.
    let rects = await app.tileRects();
    await waitFor(
      async () => {
        rects = await app.tileRects();
        return near(rects[kinds.web[0]], webAt) &&
          near(rects[kinds.terminal[0]], termAt) &&
          near(rects[kinds.coding[0]], codeAt);
      },
      2000,
      "layout tiles settled into final rects",
    );
    assertNear(rects[kinds.web[0]], webAt, "the web tile (top left)");
    assertNear(rects[kinds.terminal[0]], termAt, "the terminal (top right)");
    assertNear(rects[kinds.coding[0]], codeAt, "the Coding tile (bottom)");
    const top = rects[kinds.web[0]].h;
    const bottom = rects[kinds.coding[0]].h;
    assert(Math.abs(top / (top + bottom) - 0.7) < 0.02, `${top} / ${bottom}`);
  });

  test(
    "startup: restore brings the web tiles back at their pages after a relaunch",
    async (app) => {
      await withPages(async (pages) => {
        const { term, web, url } = await openPageA(app, pages);
        // The terminal is focused at the quit (a reload waits for its prompt).
        await app.focusChip(term);
        await app.openSettings("general");
        assertEquals(
          await app.eval(() =>
            document.querySelector<HTMLSelectElement>(
              "[data-testid=setting-startup-mode]",
            )!.value
          ),
          "hub",
        );
        await app.choose("[data-testid=setting-startup-mode]", "restore");
        await waitFor(
          () =>
            app.eval(() =>
              JSON.parse(
                localStorage.getItem("qutty.demo.layouts.v1") ?? "null",
              )
                ?.startup?.mode === "restore"
            ),
          3000,
          "the restore startup setting saved",
        );
        await app.closeSettings();
        await app.focusChip(term);
        // Let the snapshot save (it is debounced).
        await new Promise((r) => setTimeout(r, 800));

        await app.reload();
        await waitFor(
          async () => (await app.count("[data-testid=chip]")) === 2,
          5000,
          "2 tiles after the relaunch",
        );
        await waitFor(
          () => app.exists(`${tileSel(web)}[data-web=true]`),
          3000,
          "the web tile back",
        );
        // Unfocused restored web tiles stay deferred at startup (no eager load/autoplay).
        await waitFor(
          () =>
            app.exists(
              `${
                tileSel(web)
              } [data-testid=web-sleeping][data-reason=restored]`,
            ),
          3000,
          "unfocused web tile deferred after relaunch",
        );
        assertEquals(await frameSrc(app, web), null);
        // The terminal starts afresh in its tile.
        assertEquals(await app.focusedId(), term);
        await app.waitForPrompt(term);
        // Focusing the deferred web tile wakes it and loads its restored page.
        await app.focusChip(web);
        await waitFor(
          async () => (await frameSrc(app, web)) === url,
          5000,
          url,
        );
      });
    },
    { query: "relaunch=1" },
  );

  test(
    "startup: one empty window opens nothing of the last session",
    async (app) => {
      await withPages(async (pages) => {
        const { term } = await openPageA(app, pages);
        await app.focusChip(term);
        await app.openSettings("general");
        await app.choose("[data-testid=setting-startup-mode]", "empty");
        await waitFor(
          () =>
            app.eval(() =>
              JSON.parse(
                localStorage.getItem("qutty.demo.layouts.v1") ?? "null",
              )
                ?.startup?.mode === "empty"
            ),
          3000,
          "the startup setting saved",
        );
        await app.closeSettings();
        await app.focusChip(term);
        await new Promise((r) => setTimeout(r, 800));

        await app.reload();
        await waitFor(
          async () => (await app.count("[data-testid=chip]")) === 1,
          5000,
          "1 tile after the relaunch",
        );
        assertEquals((await tileKinds(app)).web, []);
      });
    },
    { query: "relaunch=1" },
  );

  test(
    "startup: default Start Hub mode opens with zero tabs and quick-launch cards for everything",
    async (app) => {
      await withPages(async (pages) => {
        const { term } = await openPageA(app, pages);
        await app.focusChip(term);
        await new Promise((r) => setTimeout(r, 800));

        await app.reload({ expectEmpty: true });
        await waitFor(
          () => app.exists("[data-testid=start-hub]"),
          5000,
          "Start Hub after relaunch",
        );
        assertEquals(await app.count("[data-testid=chip]"), 0);
        for (
          const tid of [
            "empty-new",
            "empty-new-coding",
            "empty-new-web",
            "empty-new-editor",
            "empty-new-scm",
            "empty-new-ssh",
            "empty-new-vnc",
            "empty-new-rdp",
            "empty-new-rtci",
            "empty-new-jupyter",
            "start-hub-course-packs",
          ]
        ) {
          assert(
            await app.exists(`[data-testid=${tid}]`),
            `expected Start Hub button ${tid}`,
          );
        }
      });
    },
    { query: "relaunch=1" },
  );
});
