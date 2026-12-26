// The web tiles' browser parts against the demo backend and the local test site (the iframe
// engine, which headless Chromium uses): the star and the bookmarks bar, the bookmark manager
// (rename, delete and Undo), Settings → Links → "Show bookmarks bar", the browser keys over a
// focused web tile (⌘L, ⌘[, ⌘= zooming the page and not the terminals' font), the address
// field's suggestions from the visited pages, words searching the chosen engine, the start page,
// History by day, a private window recording nothing, and browser profiles (a window per profile,
// History kept apart, the profile restored).

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { type App, suite, waitFor, type WebPages } from "./harness.ts";
import { textOf, tileSel } from "./ssh_helpers.ts";
import { pickInSub } from "./launch_helpers.ts";
import { modClick } from "./link_helpers.ts";
import {
  frameSrc,
  goTo,
  newWebTile,
  openPageA,
  printUrl,
  shows,
  webBarSel,
  withPages,
} from "./web_helpers.ts";

/** The titles on the workspace bookmarks bar. */
const barTitles = (app: App, _id?: string) =>
  app.eval(
    (sel: string) =>
      [...document.querySelectorAll(sel)].map((el) =>
        el.querySelector(".bm-title")!.textContent
      ),
    `[data-testid=workspace-bookmarks-bar] [data-testid=bm-item]`,
  );

/** Add a browser profile named `name` in Settings → Links & web → Profiles; its id. */
async function addProfile(app: App, name: string): Promise<string> {
  await app.openSettings("links");
  await app.click("[data-testid=profile-new-name]");
  await app.page.keyboard.type(name);
  await app.press("Enter");
  return await waitFor(
    () =>
      app.eval((n: string) => {
        const row = [...document.querySelectorAll<HTMLElement>(
          "[data-testid=profile-row]",
        )].find((r) =>
          r.querySelector<HTMLInputElement>("[data-testid=profile-name]")
            ?.value === n
        );
        return row?.dataset.profile ?? null;
      }, name),
    3000,
    `the profile ${name}`,
  );
}

/** Star the page web tile `id` shows, name the bookmark `name`, and press Enter. */
async function star(app: App, id: string, name: string): Promise<void> {
  await app.click(`${webBarSel(id)} [data-testid=web-star]`);
  await waitFor(
    () => app.exists("[data-testid=bm-popover][data-mode=star]"),
    3000,
    "the star's popover",
  );
  // The name is focused and selected: typing replaces it.
  await waitFor(
    () =>
      app.eval(() =>
        document.activeElement?.getAttribute("data-testid") ===
          "bm-popover-name"
      ),
    2000,
    "the name focused",
  );
  await app.page.keyboard.type(name);
  await app.press("Enter");
  await waitFor(
    async () => !(await app.exists("[data-testid=bm-popover]")),
    2000,
    "the popover closed",
  );
}

/** Give web tile `id`'s body the keyboard (not the cross-origin frame, which keeps keys). */
async function focusBody(app: App, id: string): Promise<void> {
  await app.eval(
    (sel: string) => document.querySelector<HTMLElement>(sel)!.focus(),
    `${tileSel(id)} [data-testid=web-body]`,
  );
}

/** A web tile on page A, then gone on to page B (so Back has somewhere to go). */
async function openAThenB(
  app: App,
  pages: WebPages,
): Promise<{ web: string; a: string; b: string }> {
  const { web, url: a } = await openPageA(app, pages);
  const b = `${pages.origin}/b`;
  await goTo(app, web, b);
  await shows(app, pages, web, b);
  return { web, a, b };
}

const activeTestid = (app: App) =>
  app.eval(() => document.activeElement?.getAttribute("data-testid") ?? null);

suite("web browser", (test) => {
  test("star a page: it is on the bar, and a click on it goes back there", async (app) => {
    await withPages(async (pages) => {
      const { web, url: a } = await openPageA(app, pages);
      assertEquals(await barTitles(app, web), [], "an empty bar");
      assert(
        await app.exists(
          "[data-testid=workspace-bookmarks-bar] [data-testid=bm-empty]",
        ),
      );
      assertEquals(
        await app.exists(`${tileSel(web)} [data-testid=bm-bar]`),
        false,
        "bookmarks bar lives at the top of the workspace, not inside the tile",
      );
      assertEquals(
        await app.attr(
          `${webBarSel(web)} [data-testid=web-star]`,
          "aria-pressed",
        ),
        "false",
      );
      await star(app, web, "Page A");
      assertEquals(await barTitles(app, web), ["Page A"]);
      assertEquals(
        await app.attr(
          `${webBarSel(web)} [data-testid=web-star]`,
          "aria-pressed",
        ),
        "true",
      );
      // Saved on its own key, not in the settings.
      const stored = await app.eval(() =>
        JSON.parse(localStorage.getItem("qutty.bookmarks.v1") ?? "null")
      );
      assertEquals(
        stored.nodes.filter((n: { kind: string }) => n.kind === "bookmark")
          .map((n: { url: string }) => n.url),
        [a],
      );

      // Elsewhere, the star is empty; the bar's entry goes back.
      const b = `${pages.origin}/b`;
      await goTo(app, web, b);
      await shows(app, pages, web, b);
      assertEquals(
        await app.attr(
          `${webBarSel(web)} [data-testid=web-star]`,
          "aria-pressed",
        ),
        "false",
      );
      await app.click(
        "[data-testid=workspace-bookmarks-bar] [data-testid=bm-item]",
      );
      await waitFor(
        async () => (await frameSrc(app, web)) === a,
        5000,
        "page A",
      );
      // Http: the address field says it is not secure.
      assertEquals(
        await app.attr(
          `${webBarSel(web)} [data-testid=web-security]`,
          "data-secure",
        ),
        "false",
      );
    });
  });

  test("the manager: rename a bookmark, delete it, undo", async (app) => {
    await withPages(async (pages) => {
      const { web } = await openPageA(app, pages);
      await star(app, web, "Page A");
      // Web Browser → Bookmark Manager in the + menu.
      await pickInSub(app, "web", "[data-testid=launch-bookmarks]");
      await waitFor(
        () => app.exists("[data-testid=bm-manager]"),
        3000,
        "the manager",
      );
      const rows = () =>
        app.eval(() =>
          [...document.querySelectorAll(
            "[data-testid=bmm-row] [data-testid=bmm-title]",
          )]
            .map((el) => el.textContent)
        );
      assertEquals(await rows(), ["Page A"]);

      // Rename inline: double click the name, type, Enter.
      await app.eval(() =>
        document.querySelector("[data-testid=bmm-title]")!.dispatchEvent(
          new MouseEvent("dblclick", { bubbles: true }),
        )
      );
      await waitFor(
        () => app.exists("[data-testid=bmm-edit-title]"),
        2000,
        "the name field",
      );
      await app.page.keyboard.type("Renamed");
      await app.press("Enter");
      await waitFor(
        async () => (await rows())[0] === "Renamed",
        2000,
        "renamed",
      );
      assertEquals(await barTitles(app, web), ["Renamed"], "the bar follows");

      // Delete it (the row picked, Delete), then Undo in the toast.
      await app.click("[data-testid=bmm-row]");
      await app.click("[data-testid=bmm-delete]");
      await waitFor(async () => (await rows()).length === 0, 2000, "deleted");
      assertEquals(await barTitles(app, web), []);
      assert(await app.exists("[data-testid=bmm-toast]"));
      await app.click("[data-testid=bmm-undo]");
      await waitFor(async () => (await rows())[0] === "Renamed", 2000, "back");
      assertEquals(await barTitles(app, web), ["Renamed"]);
      assertEquals(await app.exists("[data-testid=bmm-toast]"), false);

      // Search finds it; Escape clears the search, then closes the manager.
      await app.click("[data-testid=bmm-search]");
      await app.page.keyboard.type("nothing-like-it");
      await waitFor(
        () => app.exists("[data-testid=bmm-empty]"),
        2000,
        "no match",
      );
      await app.press("Escape");
      await waitFor(
        async () => (await rows()).length === 1,
        2000,
        "the search cleared",
      );
      await app.press("Escape");
      await waitFor(
        async () => !(await app.exists("[data-testid=bm-manager]")),
        2000,
        "the manager closed",
      );
    });
  });

  test("Settings → Links → Show bookmarks bar hides the bar", async (app) => {
    await withPages(async (pages) => {
      await openPageA(app, pages);
      assert(
        await app.exists(
          "[data-testid=workspace-bookmarks-bar] [data-testid=bm-bar]",
        ),
      );
      await app.openSettings("links");
      await app.eval(() =>
        document.querySelector<HTMLInputElement>(
          "[data-testid=setting-links-bookmarks-bar]",
        )!.click()
      );
      await waitFor(
        async () => (await app.settings()).links?.bookmarksBar === false,
        2000,
        "the setting saved",
      );
      await app.closeSettings();
      assertEquals(
        await app.exists("[data-testid=workspace-bookmarks-bar]"),
        false,
      );
    });
  });

  test("browser keys over a web tile: ⌘L, ⌘[ back, ⌘= zooms the page, not the font", async (app) => {
    await withPages(async (pages) => {
      const { web, a } = await openAThenB(app, pages);

      // ⌘L: the address field, its text selected.
      await focusBody(app, web);
      await app.shortcut("KeyL");
      await waitFor(
        async () => (await activeTestid(app)) === "web-address",
        2000,
        "⌘L",
      );
      assert(
        await app.eval(() => {
          const el = document.activeElement as HTMLInputElement;
          return el.selectionStart === 0 && el.selectionEnd === el.value.length;
        }),
        "selected",
      );

      // ⌘[: back (not the tile cycle).
      const mru = await app.mru();
      await focusBody(app, web);
      await app.shortcut("BracketLeft");
      await waitFor(
        async () => (await frameSrc(app, web)) === a,
        5000,
        "back to A",
      );
      assertEquals(await app.mru(), mru, "no cycle");
      assertEquals(await app.focusedId(), web);

      // ⌘=: the page zooms (the pill), the terminals' font stays.
      const font = (await app.settings()).fontSize;
      assertEquals(
        await app.exists(`${webBarSel(web)} [data-testid=web-zoom]`),
        false,
      );
      await focusBody(app, web);
      await app.shortcut("Equal");
      await waitFor(
        async () =>
          (await app.eval(
            (sel: string) => document.querySelector(sel)?.textContent ?? null,
            `${webBarSel(web)} [data-testid=web-zoom]`,
          )) === "110%",
        2000,
        "the zoom pill",
      );
      assertEquals(
        (await app.settings()).fontSize,
        font,
        "the font is unchanged",
      );
      // Remembered for the site.
      const zoom = await app.eval(() =>
        JSON.parse(localStorage.getItem("qutty.web-zoom.v1") ?? "null")
      );
      assertEquals(zoom.sites, { [new URL(pages.origin).host]: 1.1 });
      // ⌘0: back to 100%, the pill goes.
      await focusBody(app, web);
      await app.shortcut("Digit0");
      await waitFor(
        async () =>
          !(await app.exists(`${webBarSel(web)} [data-testid=web-zoom]`)),
        2000,
        "100%",
      );
      // From a terminal, ⌘= zooms that tile (its indicator), not the page nor Settings' font.
      const term = (await app.tiles()).find((t) => t.id !== web)!.id;
      await app.focusChip(term);
      await app.shortcut("Equal");
      await waitFor(
        async () =>
          (await app.eval(
            (sel: string) => document.querySelector(sel)?.textContent ?? null,
            `${tileSel(term)} [data-testid=tile-zoom]`,
          )) === "110%",
        2000,
        "the terminal tile zoomed",
      );
      assertEquals((await app.settings()).fontSize, font);
      assertEquals(
        await app.exists(`${webBarSel(web)} [data-testid=web-zoom]`),
        false,
        "the page stays at 100%",
      );
    });
  });

  test("the address field suggests visited pages", async (app) => {
    await withPages(async (pages) => {
      const { web, a, b } = await openAThenB(app, pages);

      await app.click(`${webBarSel(web)} [data-testid=web-address]`);
      await waitFor(
        async () => (await activeTestid(app)) === "web-address",
        2000,
        "focused",
      );
      await app.page.keyboard.type("localhost");
      await waitFor(
        () => app.exists("[data-testid=web-suggest]"),
        2000,
        "suggestions",
      );
      const urls = await app.eval(() =>
        [...document.querySelectorAll<HTMLElement>(
          "[data-testid=web-suggest-row]:not([data-kind=search])",
        )]
          .map((el) => el.dataset.url)
      );
      assertEquals(new Set(urls), new Set([a, b]));
      // "localhost" is an address: the search row comes last.
      assertEquals(
        await app.eval(() =>
          document.querySelector<HTMLElement>(
            "[data-testid=web-suggest-row]:last-child",
          )?.dataset.kind
        ),
        "search",
      );
      // ↓ picks the first; Enter goes there.
      const first = urls[0]!;
      await app.press("ArrowDown");
      await app.press("Enter");
      await waitFor(
        async () => (await frameSrc(app, web)) === first,
        5000,
        first,
      );
      assertEquals(await app.exists("[data-testid=web-suggest]"), false);

      // Escape closes the list and keeps the text; a second Escape leaves the field.
      await app.click(`${webBarSel(web)} [data-testid=web-address]`);
      await app.page.keyboard.type("local");
      await waitFor(
        () => app.exists("[data-testid=web-suggest]"),
        2000,
        "suggestions",
      );
      await app.press("Escape");
      await waitFor(
        async () => !(await app.exists("[data-testid=web-suggest]")),
        2000,
        "closed",
      );
      assertEquals(await activeTestid(app), "web-address");
      await app.press("Escape");
      await waitFor(
        async () => (await activeTestid(app)) === "web-body",
        2000,
        "left",
      );
    });
  });

  test("words in the address field search the chosen engine", async (app) => {
    await withPages(async (pages) => {
      const { web } = await openPageA(app, pages);
      await app.openSettings("links");
      await app.eval(() => {
        const el = document.querySelector<HTMLSelectElement>(
          "[data-testid=setting-browser-search]",
        )!;
        el.value = "duckduckgo";
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await waitFor(
        async () => (await app.settings()).links?.search === "duckduckgo",
        2000,
        "the engine saved",
      );
      await app.closeSettings();

      await app.click(`${webBarSel(web)} [data-testid=web-address]`);
      await waitFor(
        async () => (await activeTestid(app)) === "web-address",
        2000,
        "focused",
      );
      await app.page.keyboard.type("qutty browser");
      const want = "https://duckduckgo.com/?q=qutty%20browser";
      // "Search DuckDuckGo for …" is the first suggestion.
      await waitFor(
        async () =>
          (await app.eval(() => {
            const row = document.querySelector<HTMLElement>(
              "[data-testid=web-suggest-row]",
            );
            return row ? `${row.dataset.kind} ${row.dataset.url}` : null;
          })) === `search ${want}`,
        2000,
        "the search suggestion first",
      );
      assertStringIncludes(
        await textOf(app, "[data-testid=web-suggest-row]"),
        "Search DuckDuckGo for",
      );
      await app.press("Enter");
      // The demo's iframe engine cannot show the results: the tile is at the search's URL and
      // offers the default browser.
      await waitFor(
        () => app.exists(`${tileSel(web)} [data-testid=web-notice]`),
        3000,
        "at the search",
      );
      assertEquals(
        await app.eval(
          (s: string) => document.querySelector<HTMLInputElement>(s)!.value,
          `${webBarSel(web)} [data-testid=web-address]`,
        ),
        want,
      );
    });
  });

  test("the start page shows bookmarks and most visited; × takes a site off", async (app) => {
    await withPages(async (pages) => {
      const { web, a, b } = await openAThenB(app, pages);
      await star(app, web, "Page B");
      // Home is the start page by default.
      await app.click(`${webBarSel(web)} [data-testid=web-home]`);
      await waitFor(
        () => app.exists(`${tileSel(web)} [data-testid=start-page]`),
        3000,
        "the start page",
      );
      assertEquals(
        await frameSrc(app, web),
        null,
        "no frame: drawn by the tile",
      );
      assertEquals(
        await app.eval(
          (s: string) => document.querySelector<HTMLInputElement>(s)!.value,
          `${webBarSel(web)} [data-testid=web-address]`,
        ),
        "",
      );
      assertStringIncludes(
        await textOf(app, `${tileSel(web)} [data-testid=start-bookmarks]`),
        "Page B",
      );
      const top = () =>
        app.eval(
          (s: string) =>
            [...document.querySelectorAll<HTMLElement>(s)].map((el) =>
              el.dataset.url
            ),
          `${tileSel(web)} [data-testid=start-top-item]`,
        );
      assertEquals(new Set(await top()), new Set([a, b]));
      // × takes A off Most visited (its history stays).
      await app.eval(
        (s: string, url: string) =>
          document.querySelector<HTMLElement>(
            `${s} [data-testid=start-top-item][data-url="${url}"] [data-testid=start-top-remove]`,
          )!.click(),
        tileSel(web),
        a,
      );
      await waitFor(
        async () => JSON.stringify(await top()) === JSON.stringify([b]),
        2000,
        "A taken off",
      );
      assertStringIncludes(
        await textOf(app, `${tileSel(web)} [data-testid=start-recent]`),
        new URL(a).host,
      );
      // A bookmark goes there, in this tile.
      await app.click(`${tileSel(web)} [data-testid=start-bookmark]`);
      await shows(app, pages, web, b);
    });
  });

  test("History lists the visits by day; × forgets one", async (app) => {
    await withPages(async (pages) => {
      const { web, a, b } = await openAThenB(app, pages);
      await app.click(`${webBarSel(web)} [data-testid=web-tools]`);
      await waitFor(
        () => app.exists("[data-testid=web-tools-menu]"),
        2000,
        "the browser menu",
      );
      await app.click(
        '[data-testid=web-tools-menu] [data-testid=web-menu-item][data-id="history"]',
      );
      await waitFor(
        () => app.exists("[data-testid=history-dialog]"),
        2000,
        "History",
      );
      const rows = () =>
        app.eval(() =>
          [...document.querySelectorAll<HTMLElement>(
            "[data-testid=history-row]",
          )].map((el) => el.dataset.url)
        );
      assertEquals(await rows(), [b, a], "newest first");
      assertStringIncludes(
        await textOf(app, "[data-testid=history-day]"),
        "Today",
      );
      await app.eval(
        (url: string) =>
          document.querySelector<HTMLElement>(
            `[data-testid=history-row][data-url="${url}"] [data-testid=history-remove]`,
          )!.click(),
        a,
      );
      await waitFor(
        async () => JSON.stringify(await rows()) === JSON.stringify([b]),
        2000,
        "A forgotten",
      );
      // Cookies and the cache wait for a runtime that can clear them; History clears now.
      await app.click("[data-testid=history-clear-open]");
      await waitFor(
        () => app.exists("[data-testid=history-clear-panel]"),
        2000,
        "the clear panel",
      );
      assertEquals(
        await app.eval(() =>
          document.querySelector<HTMLInputElement>(
            "[data-testid=history-clear-cookies]",
          )!.disabled
        ),
        true,
      );
      assert(await app.exists("[data-testid=history-clear-runtime]"));
      await app.click("[data-testid=history-clear-confirm]");
      await waitFor(
        () => app.exists("[data-testid=history-empty]"),
        2000,
        "the last hour cleared",
      );
    });
  });

  test("closing a web tile saves its full tab history in History dialog and restoring restores Back/Forward + app://history", async (app) => {
    await withPages(async (pages) => {
      const { web, a, b } = await openAThenB(app, pages);
      // Close the web tile after visiting A -> B
      await app.click(`${tileSel(web)} [data-testid=tile-close]`);
      await waitFor(
        async () => !(await app.exists(tileSel(web))),
        2000,
        "closed web tile gone",
      );

      // Open a fresh web tile and pull up the History dialog -> Recently closed tabs
      const { web: fresh } = await openPageA(app, pages);
      await app.click(`${webBarSel(fresh)} [data-testid=web-tools]`);
      await waitFor(
        () => app.exists("[data-testid=web-tools-menu]"),
        2000,
        "browser menu",
      );
      await app.click(
        '[data-testid=web-tools-menu] [data-testid=web-menu-item][data-id="history"]',
      );
      await waitFor(
        () => app.exists("[data-testid=history-closed-tab]"),
        2000,
        "recently closed tab listed in History dialog",
      );
      assertStringIncludes(
        await textOf(app, "[data-testid=history-closed-count]"),
        "2 pages",
      );
      // Expand the closed tab to inspect its saved history list
      await app.click("[data-testid=history-closed-expand]");
      await waitFor(
        () => app.exists("[data-testid=history-closed-trail]"),
        2000,
        "closed tab trail expanded",
      );
      const trailUrls = await app.eval(() =>
        [...document.querySelectorAll<HTMLElement>(
          "[data-testid=history-closed-trail-entry]",
        )].map((el) => el.dataset.url)
      );
      assertEquals(trailUrls, [a, b]);

      // Restore the closed tab -> opens at B with Back enabled to go back to A!
      const beforeIds = (await app.tiles()).map((t) => t.id);
      await app.click("[data-testid=history-closed-tab] .history-closed-row");
      const restored = await waitFor(
        async () =>
          (await app.tiles()).map((t) => t.id).find((id) =>
            !beforeIds.includes(id)
          ) ?? null,
        3000,
        "restored web tile opened",
      );
      await shows(app, pages, restored, b);
      // Click Back -> goes back to A from restored tab history!
      await app.click(`${webBarSel(restored)} [data-testid=web-back]`);
      await shows(app, pages, restored, a);
      // Click Forward -> returns to B!
      await app.click(`${webBarSel(restored)} [data-testid=web-forward]`);
      await shows(app, pages, restored, b);

      // Navigate to `app://history` in the address bar -> renders full chronological History page
      await goTo(app, restored, "app://history");
      await waitFor(
        () => app.exists(`${tileSel(restored)} [data-testid=app-history-page]`),
        2000,
        "app://history page rendered",
      );
      assertEquals(
        await app.attr(
          `${webBarSel(restored)} [data-testid=web-security]`,
          "data-security-state",
        ),
        "app",
      );
      // Switch to By group view
      await app.click("[data-testid=ah-tab-group]");
      await waitFor(
        () => app.exists("[data-testid=ah-group-card]"),
        2000,
        "By group view rendered",
      );
    });
  });

  test("a private window records no history", async (app) => {
    await withPages(async (pages) => {
      const peer = await app.openPeer("private=ws-e2e01");
      try {
        assertEquals(
          await peer.attr("[data-testid=bar]", "data-private"),
          "true",
        );
        assert(await peer.exists("[data-testid=bar-private]"));
        const { url } = await openPageA(peer, pages);
        // Loaded, and given time to record (it would be at once).
        await new Promise((r) => setTimeout(r, 300));
        const stored = await peer.eval(() =>
          localStorage.getItem("qutty.history.v1") ?? ""
        );
        assertEquals(stored.includes(url), false, "no visit recorded");
      } finally {
        await peer.page.close();
      }
      // A normal window records the same page.
      const { url } = await openPageA(app, pages);
      await waitFor(
        async () =>
          (await app.eval(() => localStorage.getItem("qutty.history.v1") ?? ""))
            .includes(url),
        3000,
        "recorded in a normal window",
      );
    });
  });

  test("profiles: create one and open a window with it", async (app) => {
    const id = await addProfile(app, "Work");
    const peer = await app.openPeer(`profile=${id}`);
    try {
      assertEquals(await peer.attr("[data-testid=bar]", "data-profile"), id);
      await waitFor(
        async () =>
          (await textOf(peer, "[data-testid=bar-profile]")).includes("Work"),
        3000,
        "the bar's profile chip",
      );
      // Settings marks the window's own profile, which it cannot delete from it.
      await peer.openSettings("links");
      const row = `[data-testid=profile-row][data-profile="${id}"]`;
      assert(await peer.exists(`${row} [data-testid=profile-here]`));
      assertEquals(
        await peer.eval(
          (s: string) => document.querySelector<HTMLButtonElement>(s)!.disabled,
          `${row} [data-testid=profile-delete]`,
        ),
        true,
      );
    } finally {
      await peer.page.close();
    }
    // The Default window has no chip.
    assert(!(await app.exists("[data-testid=bar-profile]")));
  });

  test("profiles: History in another profile is not Default's", async (app) => {
    await withPages(async (pages) => {
      const id = await addProfile(app, "Second");
      await app.closeSettings();
      const peer = await app.openPeer(`profile=${id}`);
      let url = "";
      try {
        ({ url } = await openPageA(peer, pages));
        await waitFor(
          async () =>
            (await peer.eval(
              (k: string) => localStorage.getItem(k) ?? "",
              `profiles/${id}/qutty.history.v1`,
            )).includes(url),
          3000,
          "recorded in the profile",
        );
      } finally {
        await peer.page.close();
      }
      // Default's History never saw it.
      const stored = await app.eval(() =>
        localStorage.getItem("qutty.history.v1") ?? ""
      );
      assertEquals(stored.includes(url), false);
      // Deleting the profile (asked first) wipes its History.
      await app.openSettings("links");
      const row = `[data-testid=profile-row][data-profile="${id}"]`;
      await app.click(`${row} [data-testid=profile-delete]`);
      await waitFor(
        () => app.exists("[data-testid=profile-confirm]"),
        2000,
        "the question",
      );
      await app.click("[data-testid=profile-delete-confirm]");
      await waitFor(
        async () => !(await app.exists(row)),
        3000,
        "the profile gone",
      );
      assertEquals(
        await app.eval(
          (k: string) => localStorage.getItem(k),
          `profiles/${id}/qutty.history.v1`,
        ),
        null,
      );
    });
  });

  test("profiles: a relaunch keeps the window's profile", async (app) => {
    await withPages(async (pages) => {
      const id = await addProfile(app, "Kept");
      await app.openSettings("general");
      await app.choose("[data-testid=setting-startup-mode]", "restore");
      await waitFor(
        () =>
          app.eval(() =>
            JSON.parse(
              localStorage.getItem("qutty.demo.layouts.v1") ?? "null",
            )?.startup?.mode === "restore"
          ),
        3000,
        "the restore startup setting saved",
      );
      await app.closeSettings();
      const peer = await app.openPeer(`relaunch=1&profile=${id}`);
      try {
        const { term, web, url } = await openPageA(peer, pages);
        await peer.focusChip(term);
        // Let the snapshot save (it is debounced).
        await new Promise((r) => setTimeout(r, 800));
        // Opened again without the query: its snapshot gives the profile back.
        await peer.page.goto(`${peer.origin}/?pty=demo&test=1&relaunch=1`, {
          waitUntil: "load",
        });
        await peer.waitReady();
        await waitFor(
          async () =>
            (await peer.attr("[data-testid=bar]", "data-profile")) === id,
          5000,
          "the profile back",
        );
        await waitFor(
          () => peer.exists(`${tileSel(web)}[data-web=true]`),
          3000,
          "the web tile back",
        );
        // Unfocused restored web tiles stay deferred at startup until activated.
        await waitFor(
          () =>
            peer.exists(
              `${
                tileSel(web)
              } [data-testid=web-sleeping][data-reason=restored]`,
            ),
          3000,
          "unfocused web tile deferred after relaunch",
        );
        assertEquals(await frameSrc(peer, web), null);
        await peer.focusChip(web);
        await waitFor(
          async () => (await frameSrc(peer, web)) === url,
          5000,
          url,
        );
      } finally {
        await peer.page.close();
      }
    });
  });

  test("site settings popover: padlock opens security status and per-site permissions", async (app) => {
    await withPages(async (pages) => {
      const { web } = await openPageA(app, pages);
      // Clicking the security button opens the Site Settings popover.
      await app.click(`${webBarSel(web)} [data-testid=web-security]`);
      await waitFor(
        () => app.exists("[data-testid=site-popover]"),
        3000,
        "site settings popover",
      );
      assertEquals(
        await app.attr("[data-testid=site-popover]", "data-secure"),
        "false",
      );
      // Change Camera permission from Ask to Allow; Reset permissions appears.
      await app.eval(() => {
        const sel = document.querySelector<HTMLSelectElement>(
          '[data-testid="site-info-perm-select"][data-kind="camera"]',
        );
        if (!sel) throw new Error("camera select missing");
        sel.value = "allow";
        sel.dispatchEvent(new Event("input", { bubbles: true }));
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await waitFor(
        () => app.exists("[data-testid=site-info-reset-perms]"),
        3000,
        "reset permissions button",
      );
      assertEquals(
        await app.eval(() =>
          document.querySelector<HTMLSelectElement>(
            '[data-testid="site-info-perm-select"][data-kind="camera"]',
          )?.value
        ),
        "allow",
      );
      // Resetting permissions returns Camera to Ask and hides the reset button.
      await app.click("[data-testid=site-info-reset-perms]");
      await waitFor(
        async () => !(await app.exists("[data-testid=site-info-reset-perms]")),
        3000,
        "reset permissions hidden",
      );
      assertEquals(
        await app.eval(() =>
          document.querySelector<HTMLSelectElement>(
            '[data-testid="site-info-perm-select"][data-kind="camera"]',
          )?.value
        ),
        "ask",
      );
      // Escape closes the popover.
      await app.page.keyboard.press("Escape");
      await waitFor(
        async () => !(await app.exists("[data-testid=site-popover]")),
        3000,
        "site settings closed",
      );
    });
  });

  test("address bar inline completion: completes host/path with selected suffix, Enter goes, Backspace clears", async (app) => {
    await withPages(async (pages) => {
      const { web, a } = await openAThenB(app, pages);
      const u = new URL(a);
      const host = u.host; // e.g. localhost:54321

      // Type a short prefix of the host ("loc"): input autocompletes host with suffix selected.
      await app.click(`${webBarSel(web)} [data-testid=web-address]`);
      await waitFor(
        async () => (await activeTestid(app)) === "web-address",
        2000,
        "address focused",
      );
      await app.page.keyboard.type("loc");
      await waitFor(
        async () =>
          await app.eval((sel: string) => {
            const el = document.querySelector<HTMLInputElement>(sel);
            return el?.value ?? "";
          }, `${webBarSel(web)} [data-testid=web-address]`) === host,
        2000,
        "inline host completion",
      );
      const sel = await app.eval((s: string) => {
        const el = document.querySelector<HTMLInputElement>(s)!;
        return [el.selectionStart, el.selectionEnd];
      }, `${webBarSel(web)} [data-testid=web-address]`);
      assertEquals(sel, [3, host.length]);

      // Backspace clears the selected completion without immediately re-completing.
      await app.press("Backspace");
      await waitFor(
        async () =>
          await app.eval(
            (s: string) =>
              document.querySelector<HTMLInputElement>(s)?.value ?? "",
            `${webBarSel(web)} [data-testid=web-address]`,
          ) === "loc",
        2000,
        "completion cleared on Backspace",
      );

      // Typing past the slash completes the full path, ArrowRight accepts it, and Enter navigates.
      await focusBody(app, web);
      await app.shortcut("KeyL");
      await waitFor(
        async () => (await activeTestid(app)) === "web-address",
        2000,
        "address focused via ⌘L",
      );
      await app.page.keyboard.type(`${host}/`);
      let completed = "";
      await waitFor(
        async () => {
          completed = await app.eval(
            (s: string) =>
              document.querySelector<HTMLInputElement>(s)?.value ?? "",
            `${webBarSel(web)} [data-testid=web-address]`,
          );
          return completed === `${host}/a` || completed === `${host}/b`;
        },
        2000,
        "inline path completion",
      );
      await app.press("ArrowRight");
      const accepted = await app.eval((s: string) => {
        const el = document.querySelector<HTMLInputElement>(s)!;
        return [el.selectionStart, el.selectionEnd, el.value.length];
      }, `${webBarSel(web)} [data-testid=web-address]`);
      assertEquals(accepted[0], accepted[2]);
      assertEquals(accepted[1], accepted[2]);
      await app.press("Enter");
      await waitFor(
        async () => (await frameSrc(app, web)) === `http://${completed}`,
        5000,
        `navigated to http://${completed}`,
      );
    });
  });

  test("reader mode: toggles clean article view, adjusts typography, and exits", async (app) => {
    const ac = new AbortController();
    let resolvePort: (p: number) => void;
    const portReady = new Promise<number>((r) => resolvePort = r);
    const server = Deno.serve({
      hostname: "127.0.0.1",
      port: 0,
      signal: ac.signal,
      onListen: (addr) => resolvePort(addr.port),
    }, () =>
      new Response(
        `<!doctype html><html><head><title>Reader Test Essay</title></head><body>` +
          `<nav>Site Navigation Junk</nav>` +
          `<article><h1>Reader Test Essay</h1>` +
          `<p>Qutty extracts the main article cleanly without clutter.</p></article>` +
          `<footer>Footer Copyright Junk</footer></body></html>`,
        {
          headers: {
            "content-type": "text/html",
            "cache-control": "no-store",
            "access-control-allow-origin": "*",
          },
        },
      ));
    try {
      const url = `http://localhost:${await portReady}/essay`;
      const term = await printUrl(app, url);
      await modClick(app, term, url);
      const web = await newWebTile(app, [term]);
      await waitFor(
        async () => (await frameSrc(app, web)) === url,
        5000,
        "essay loaded",
      );
      await waitFor(
        async () =>
          (await app.attr(
            `${tileSel(web)} [data-testid=web-body]`,
            "data-load",
          )) ===
            "complete",
        5000,
        "essay complete",
      );
      // Click the Reader button in the address bar.
      await app.click(`${webBarSel(web)} [data-testid=web-reader-btn]`);
      await waitFor(
        () =>
          app.exists(
            `${tileSel(web)} [data-testid=web-reader][data-status=ready]`,
          ),
        4000,
        "reader view ready",
      );
      assertEquals(
        await app.attr(
          `${webBarSel(web)} [data-testid=web-reader-btn]`,
          "aria-pressed",
        ),
        "true",
      );
      const readerText = await app.eval(
        (s: string) => document.querySelector(s)?.textContent ?? "",
        `${tileSel(web)} [data-testid=web-reader]`,
      );
      assert(readerText.includes("Reader Test Essay"), readerText);
      assert(
        readerText.includes("extracts the main article cleanly"),
        readerText,
      );
      assert(!readerText.includes("Site Navigation Junk"), readerText);
      // Increase font size and toggle Serif typeface.
      const beforeSize = Number(
        await app.attr(
          `${tileSel(web)} [data-testid=web-reader]`,
          "data-font-size",
        ),
      );
      await app.click(`${tileSel(web)} [data-testid=web-reader-larger]`);
      assertEquals(
        Number(
          await app.attr(
            `${tileSel(web)} [data-testid=web-reader]`,
            "data-font-size",
          ),
        ),
        beforeSize + 1,
      );
      await app.click(`${tileSel(web)} [data-testid=web-reader-font]`);
      assertEquals(
        await app.attr(
          `${tileSel(web)} [data-testid=web-reader]`,
          "data-serif",
        ),
        "true",
      );
      // Exit Reader returns to the live page.
      await app.click(`${tileSel(web)} [data-testid=web-reader-exit]`);
      await waitFor(
        async () =>
          !(await app.exists(`${tileSel(web)} [data-testid=web-reader]`)),
        3000,
        "reader view closed",
      );
      assertEquals(
        await app.attr(
          `${webBarSel(web)} [data-testid=web-reader-btn]`,
          "aria-pressed",
        ),
        "false",
      );
    } finally {
      ac.abort();
      await server.finished;
    }
  });

  test("HTTPS-Only mode: setting upgrades http:// addresses while exempting localhost", async (app) => {
    await withPages(async (pages) => {
      const { web, url: localUrl } = await openPageA(app, pages);
      // Turn on Settings → Links & web → Browser → HTTPS-Only Mode.
      await app.openSettings("links");
      await app.eval(() =>
        document.querySelector<HTMLInputElement>(
          "[data-testid=setting-browser-https-only]",
        )!.click()
      );
      await waitFor(
        async () => (await app.settings()).links.httpsOnly === true,
        2000,
        "httpsOnly enabled",
      );
      await app.closeSettings();
      // Navigating to an http:// remote address upgrades it to https://.
      await goTo(app, web, "http://example.com/secure-check");
      await waitFor(
        async () =>
          await app.eval(
            (s: string) =>
              document.querySelector<HTMLInputElement>(s)?.value ?? "",
            `${webBarSel(web)} [data-testid=web-address]`,
          ) === "https://example.com/secure-check",
        3000,
        "upgraded to https",
      );
      // Localhost remains http:// without upgrading.
      await goTo(app, web, localUrl);
      await shows(app, pages, web, localUrl);
    });
  });
});
