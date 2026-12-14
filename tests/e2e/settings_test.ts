// The Settings dialog (open/close, tabs, search, deep links, live sliders) and persistence across
// reloads; Settings → Agents → Agent integration's Codex trust warning and Re-trust (the demo's
// `?codexTrust=untrusted`).

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { DEFAULT_LAYOUT_OPTIONS } from "../../lib/layout/mod.ts";
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
} from "../../lib/workspace/store.ts";
import { type App, suite, waitFor } from "./harness.ts";

const sliderValue = (app: App, key: string) =>
  app.eval(
    (k: string) =>
      Number(
        document.querySelector<HTMLInputElement>(`[data-testid=setting-${k}]`)!
          .value,
      ),
    key,
  );

const panelOpen = (app: App) => app.exists("[data-testid=settings-panel]");

const textOf = (app: App, selector: string) =>
  app.eval(
    (s: string) => document.querySelector(s)?.textContent?.trim() ?? "",
    selector,
  );

suite("settings", (test) => {
  // ---- Panel --------------------------------------------------------------------------------

  test("panel: opens from the bar and closes with its × button", async (app) => {
    await app.openSettings();
    assertEquals(
      await app.attr("[data-testid=bar-settings]", "aria-expanded"),
      "true",
    );
    await app.click("[data-testid=settings-close]");
    await waitFor(async () => !(await panelOpen(app)), 2000, "closed");
    assertEquals(
      await app.attr("[data-testid=bar-settings]", "aria-expanded"),
      "false",
    );
  });

  test("panel: the settings button opens it; a backdrop click closes it", async (app) => {
    await app.click("[data-testid=bar-settings]");
    await waitFor(() => panelOpen(app), 2000, "open");
    // A modal: the backdrop covers the window, a click on it (not on the dialog) closes.
    const panel = (await app.rectOf("[data-testid=settings-panel]"))!;
    assert(panel.x >= 8, `room beside the dialog: ${panel.x}`);
    await app.clickAt(panel.x / 2, panel.y + panel.height / 2);
    await waitFor(async () => !(await panelOpen(app)), 2000, "closed again");
  });

  test("panel: Escape closes it", async (app) => {
    await app.openSettings("layout");
    // Focus inside the panel, then Escape.
    await app.eval(() =>
      document.querySelector<HTMLElement>("[data-testid=setting-gap]")!.focus()
    );
    await app.press("Escape");
    await waitFor(
      async () => !(await panelOpen(app)),
      2000,
      "closed by Escape",
    );
    // And with keyboard focus in the terminal.
    await app.openSettings();
    await app.focusTerminalInput((await app.focusedId())!);
    await app.press("Escape");
    await waitFor(
      async () => !(await panelOpen(app)),
      2000,
      "closed by Escape from xterm",
    );
  });

  test("panel: inside clicks do not close it", async (app) => {
    await app.openSettings("layout");
    await app.click("[data-testid=setting-pattern][data-pattern=rows]");
    await app.settingsTab("general");
    await app.click("[data-testid=setting-bar-order][data-value=created]");
    assert(await panelOpen(app), "still open after inside clicks");
  });

  test("appearance: Interface size changes the chrome's size; the system text size scales it", async (app) => {
    await app.ensureTerminals(2);
    const chrome = () =>
      app.eval(() => {
        const head = document.querySelector<HTMLElement>(
          "[data-testid=tile][data-phase=shown] .tile-head",
        )!;
        const bar = document.querySelector<HTMLElement>("[data-part=bar]")!;
        const root = document.documentElement;
        return {
          head: head.offsetHeight,
          headFont: parseFloat(getComputedStyle(head).fontSize),
          bar: bar.offsetHeight,
          size: root.dataset.uiSize ?? "",
          scale: Number(root.style.getPropertyValue("--ui-scale")),
        };
      });
    // Default: a 32px header with 13px text (Compact tighter, Large/Larger roomier).
    assertEquals(DEFAULT_SETTINGS.uiSize, "default");
    let c = await chrome();
    assertEquals([c.size, c.scale, c.head], ["default", 1, 32]);
    assert(Math.abs(c.headFont - 13) < 0.01, `${c.headFont}`);
    await app.openSettings("appearance");
    await app.click("[data-testid=setting-ui-size][data-value=compact]");
    await waitFor(async () => (await chrome()).head === 29, 3000, "29px");
    c = await chrome();
    assertEquals([c.size, c.scale], ["compact", 0.9]);
    assert(Math.abs(c.headFont - 11.7) < 0.01, `${c.headFont}`);
    assertEquals((await app.settings()).uiSize, "compact");
    await app.click("[data-testid=setting-ui-size][data-value=large]");
    await waitFor(async () => (await chrome()).head === 38, 3000, "38px");
    const large = await chrome();
    assertEquals([large.size, large.scale], ["large", 1.2]);
    assert(Math.abs(large.headFont - 15.6) < 0.01, `${large.headFont}`);
    await app.click("[data-testid=setting-ui-size][data-value=larger]");
    await waitFor(async () => (await chrome()).head === 45, 3000, "45px");
    const larger = await chrome();
    assert(larger.bar > c.bar, `bar ${larger.bar} > ${c.bar}`);
    assert(Math.abs(larger.headFont - 18.2) < 0.01, `${larger.headFont}`);
    assertEquals(
      await app.attr(
        "[data-testid=setting-ui-size][data-value=larger]",
        "aria-checked",
      ),
      "true",
    );
    // An OS text size (macOS XXL: 21/17) scales the size by half its change while "Follow
    // system text size" is on (the default), and stops when it is off.
    await app.click("[data-testid=setting-ui-size][data-value=default]");
    await app.eval(() => {
      (globalThis as { __e2eOsA11y?: unknown }).__e2eOsA11y = {
        textScale: 21 / 17,
      };
      globalThis.dispatchEvent(new Event("focus"));
    });
    await waitFor(
      async () => (await chrome()).head === 36,
      3000,
      "the header at the system text size",
    );
    await app.click("[data-testid=setting-follow-system-text]");
    await waitFor(async () => (await chrome()).head === 32, 3000, "32px");
    assertEquals((await app.settings()).followSystemTextSize, false);
    await app.closeSettings();
    await app.eval(() => {
      delete (globalThis as { __e2eOsA11y?: unknown }).__e2eOsA11y;
    });
  });

  test("dialog: fits the window, wide on big ones and nearly all of it on small ones", async (app) => {
    for (const [w, h] of [[1400, 900], [640, 480]]) {
      await app.setViewport(w, h);
      await app.openSettings();
      const r = (await app.rectOf("[data-testid=settings-panel]"))!;
      assert(
        r.x >= 0 && r.y >= 0 && r.right <= w && r.bottom <= h,
        `${w}×${h}`,
      );
      assert(r.width >= Math.min(900, w * 0.85), `wide at ${w}: ${r.width}`);
      await app.closeSettings();
    }
  });

  test("dialog: tabs switch the content, ↑/↓ walk them, and the last one is remembered", async (app) => {
    await app.openSettings();
    const selected = () =>
      app.attr("[data-testid=settings-tab][aria-selected=true]", "data-tab");
    const shownPanels = () =>
      app.eval(() =>
        [
          ...document.querySelectorAll<HTMLElement>(
            "[data-testid=settings-category]",
          ),
        ].filter((el) => !el.hidden).map((el) => el.dataset.tab)
      );
    assertEquals(await selected(), "general", "General by default");
    assertEquals(await shownPanels(), ["general"]);
    assertEquals(
      await app.attr("[data-testid=settings-tablist]", "aria-orientation"),
      "vertical",
    );
    await app.click('[data-testid=settings-tab][data-tab="layout"]');
    await waitFor(async () => (await selected()) === "layout", 2000, "layout");
    assertEquals(await shownPanels(), ["layout"]);
    assertEquals(await textOf(app, "[data-testid=settings-title]"), "Layout");
    assert(await app.exists("[data-testid=setting-gap]"));
    // A control on a hidden tab cannot take focus.
    assertEquals(
      await app.eval(() => {
        const el = document.querySelector<HTMLElement>(
          "[data-testid=setting-plus-opens]",
        )!;
        el.focus();
        return document.activeElement === el;
      }),
      false,
      "a hidden tab's control is not focusable",
    );
    // The keyboard: the selected tab has focus; ↓ and ↑ move (and wrap), Tab goes into the content.
    await app.eval(() =>
      document.querySelector<HTMLElement>(
        '[data-testid=settings-tab][aria-selected="true"]',
      )!.focus()
    );
    await app.press("ArrowDown");
    await waitFor(async () => (await selected()) === "tiles", 2000, "tiles");
    assertEquals(
      await app.eval(() =>
        (document.activeElement as HTMLElement | null)?.dataset.tab
      ),
      "tiles",
      "the new tab has focus",
    );
    await app.press("ArrowUp");
    await app.press("ArrowUp");
    await waitFor(
      async () => (await selected()) === "appearance",
      2000,
      "appearance",
    );
    await app.press("Tab");
    assert(
      await app.eval(() =>
        !!document.activeElement?.closest(
          '[data-testid=settings-category][data-tab="appearance"]',
        )
      ),
      "Tab moves into the content",
    );
    // Remembered across closing and reloading.
    await app.closeSettings();
    await app.openSettings();
    assertEquals(await selected(), "appearance");
    await waitFor(
      async () => (await app.settings()).settingsTab === "appearance",
      2000,
      "persisted",
    );
    await app.reload();
    await app.openSettings();
    assertEquals(await selected(), "appearance");
    assertEquals(await shownPanels(), ["appearance"]);
  });

  test("dialog: search finds a setting in another tab; clearing returns to the tab", async (app) => {
    await app.openSettings("general");
    // The search field has the keyboard on open.
    await waitFor(
      () =>
        app.eval(() =>
          document.activeElement?.getAttribute("data-testid") ===
            "settings-search"
        ),
      2000,
      "the search field focused",
    );
    const visible = (s: string) =>
      app.eval((sel: string) => {
        const el = document.querySelector<HTMLElement>(sel);
        return !!el && el.getClientRects().length > 0;
      }, s);
    /** Replace the search field's text with `text` (typed). */
    const search = async (text: string) => {
      await app.eval(() => {
        const el = document.querySelector<HTMLInputElement>(
          "[data-testid=settings-search]",
        )!;
        el.focus();
        el.select();
      });
      if (text) await app.page.keyboard.type(text);
      else await app.press("Backspace");
    };
    await app.page.keyboard.type("gap");
    await waitFor(
      () => visible("[data-testid=setting-gap]"),
      2000,
      "Layout's gap slider shown",
    );
    assertEquals(await visible("[data-testid=setting-bar-order]"), false);
    assertEquals(await visible("[data-testid=setting-decay]"), false);
    assertEquals(await textOf(app, "[data-testid=settings-title]"), "Search");
    // Grouped under its category's name.
    assertStringIncludes(
      await textOf(
        app,
        '[data-testid=settings-category][data-tab="layout"] .settings-category-title',
      ),
      "Layout",
    );
    // Its controls work from the results.
    await search("pattern");
    await app.click("[data-testid=setting-pattern][data-pattern=rows]");
    await waitFor(async () => (await app.pattern()) === "rows", 2000, "rows");
    // Hints count too: "recently they were used" is only in the focus-to-main hint.
    await search("recently they were used");
    await waitFor(
      () => visible("[data-testid=setting-focus-to-main]"),
      2000,
      "found by its hint",
    );
    assertEquals(await visible("[data-testid=setting-gap]"), false);
    // Links & web: the home page and the bookmarks bar are found too.
    await search("home page");
    await waitFor(
      () => visible("[data-testid=setting-links-home]"),
      2000,
      "the home page field found",
    );
    assertEquals(
      await visible("[data-testid=setting-links-bookmarks-bar]"),
      false,
    );
    await search("bookmarks bar");
    await waitFor(
      () => visible("[data-testid=setting-links-bookmarks-bar]"),
      2000,
      "the bookmarks bar switch found",
    );
    assertEquals(await visible("[data-testid=setting-links-home]"), false);
    // Nothing matches.
    await search("zzzqqq");
    await waitFor(
      () => app.exists("[data-testid=settings-no-results]"),
      2000,
      "no results",
    );
    // Cleared: back on the selected tab, everything in it shown.
    await search("");
    await waitFor(
      () => visible("[data-testid=setting-bar-order]"),
      2000,
      "General again",
    );
    assertEquals(await visible("[data-testid=setting-gap]"), false);
    assertEquals(await textOf(app, "[data-testid=settings-title]"), "General");
    assertEquals(await app.exists("[data-search-hidden]"), false);
  });

  test("dialog: Escape closes it and gives the keyboard back to the focused tile", async (app) => {
    const id = (await app.focusedId())!;
    await app.openSettings("voice");
    await app.press("Escape");
    await waitFor(async () => !(await panelOpen(app)), 2000, "closed");
    await waitFor(
      () => app.xtermHasFocus(id),
      2000,
      "the tile has the keyboard",
    );
    // The × button too.
    await app.openSettings();
    await app.click("[data-testid=settings-close]");
    await waitFor(async () => !(await panelOpen(app)), 2000, "closed by ×");
    await waitFor(() => app.xtermHasFocus(id), 2000, "the tile again");
  });

  test("dialog: a link to another tab opens it at the setting", async (app) => {
    await app.openSettings("companion");
    // Lively off: System monitor's hot companion links back to it.
    await app.click("[data-testid=setting-companion-lively]");
    await waitFor(
      async () => !(await app.settings()).companion.lively,
      2000,
      "lively off",
    );
    await app.settingsTab("monitor");
    await app.click(
      '[data-testid=settings-link][data-tab="companion"]',
    );
    await waitFor(
      async () =>
        (await app.attr(
          "[data-testid=settings-tab][aria-selected=true]",
          "data-tab",
        )) === "companion",
      2000,
      "the Companion tab",
    );
    await waitFor(
      () =>
        app.eval(() =>
          document.activeElement?.getAttribute("data-testid") ===
            "setting-companion-lively"
        ),
      2000,
      "Lively focused",
    );
    // In view inside the scrolling content.
    const row = (await app.rectOf("[data-testid=setting-companion-lively]"))!;
    const box = (await app.rectOf("[data-testid=settings-content]"))!;
    assert(row.y >= box.y && row.bottom <= box.bottom, "scrolled into view");
  });

  test("panel: slider changes re-layout live while open", async (app) => {
    await app.ensureTerminals(5);
    await app.openSettings();
    await app.setSlider("maxVisible", 2);
    assert(await panelOpen(app));
    await app.assertLayoutMatches();
    assertEquals(Object.keys(await app.tileRects()).length, 2);
    await app.setSlider("gap", 20);
    await app.assertLayoutMatches();
    const rects = Object.values(await app.tileRects());
    assert(
      rects.every((r) => r.x >= 20 && r.y >= 20),
      "the gap pads the edges",
    );
    await app.setSlider("maxVisible", 5);
    await app.setSlider("decay", 0.4);
    await app.assertLayoutMatches();
    await app.setPatternViaSettings("master-stack");
    await app.setSlider("masterRatio", 0.8);
    await app.assertLayoutMatches();
    const bounds = await app.clusterBounds();
    const focused = (await app.tileRects())[(await app.focusedId())!];
    assert(focused.w > bounds.w * 0.7, `master share ${focused.w}/${bounds.w}`);
    // The output labels follow.
    assertEquals(await sliderValue(app, "masterRatio"), 0.8);
  });

  test("panel: sliders are clamped to their ranges", async (app) => {
    await app.openSettings("layout");
    for (
      const [k, min, max] of [["decay", 0.3, 1], ["gap", 0, 32], [
        "maxVisible",
        1,
        16,
      ]] as const
    ) {
      assertEquals(
        await app.attr(`[data-testid=setting-${k}]`, "min"),
        String(min),
      );
      assertEquals(
        await app.attr(`[data-testid=setting-${k}]`, "max"),
        String(max),
      );
    }
  });

  // ---- Persistence --------------------------------------------------------------------------

  test("persistence: pattern, sliders, bar edge and order survive a reload", async (app) => {
    await app.setPatternViaSettings("rows");
    await app.setSlider("decay", 0.5);
    await app.setSlider("masterRatio", 0.7);
    await app.setSlider("maxVisible", 4);
    await app.setSlider("gap", 10);
    await app.setBarPosition("left");
    await app.setBarOrder("created");
    await app.closeSettings();
    await app.reload();
    assertEquals(await app.pattern(), "rows");
    assertEquals(await app.attr("[data-testid=bar]", "data-position"), "left");
    await app.openSettings("general");
    assertEquals(await sliderValue(app, "decay"), 0.5);
    assertEquals(await sliderValue(app, "masterRatio"), 0.7);
    assertEquals(await sliderValue(app, "maxVisible"), 4);
    assertEquals(await sliderValue(app, "gap"), 10);
    assertEquals(
      await app.attr(
        "[data-testid=setting-bar-order][aria-checked=true]",
        "data-value",
      ),
      "created",
    );
    assertEquals(
      await app.attr(
        "[data-testid=setting-bar-position][aria-checked=true]",
        "data-value",
      ),
      "left",
    );
    await app.closeSettings();
    await app.ensureTerminals(3);
    await app.assertLayoutMatches();
  });

  test("persistence: corrupt JSON falls back to the defaults without errors", async (app) => {
    await app.setPatternViaSettings("grid");
    await app.eval(
      (k: string) => localStorage.setItem(k, "{not json"),
      SETTINGS_STORAGE_KEY,
    );
    await app.reload();
    assertEquals(await app.pattern(), DEFAULT_SETTINGS.layout.pattern);
    assertEquals(
      await app.attr("[data-testid=bar]", "data-position"),
      DEFAULT_SETTINGS.barPosition,
    );
    // The app rewrites a valid value.
    await waitFor(
      async () => {
        const raw = await app.eval(
          (k: string) => localStorage.getItem(k),
          SETTINGS_STORAGE_KEY,
        );
        try {
          return JSON.parse(raw!).layout.pattern ===
            DEFAULT_SETTINGS.layout.pattern;
        } catch {
          return false;
        }
      },
      2000,
      "a valid stored value",
    );
    await app.assertLayoutMatches();
  });

  test("persistence: out-of-range and unknown values are sanitized", async (app) => {
    await app.eval(
      (k: string) =>
        localStorage.setItem(
          k,
          JSON.stringify({
            layout: {
              pattern: "bogus",
              gap: 9999,
              decay: -3,
              maxVisible: "7",
              masterRatio: null,
            },
            barPosition: "middle",
            barOrder: 42,
          }),
        ),
      SETTINGS_STORAGE_KEY,
    );
    await app.reload();
    const s = await app.settings();
    assertEquals(s.layout.pattern, DEFAULT_LAYOUT_OPTIONS.pattern);
    assertEquals(s.layout.gap, 32);
    assertEquals(s.layout.decay, 0.3);
    assertEquals(s.layout.maxVisible, DEFAULT_LAYOUT_OPTIONS.maxVisible);
    assertEquals(s.barPosition, "top");
    assertEquals(s.barOrder, "mru");
    await app.assertLayoutMatches();
  });

  test("persistence: a non-object value (a JSON number) is ignored", async (app) => {
    await app.eval(
      (k: string) => localStorage.setItem(k, "12"),
      SETTINGS_STORAGE_KEY,
    );
    await app.reload();
    assertEquals(await app.pattern(), DEFAULT_SETTINGS.layout.pattern);
  });

  // ---- Agent integration: Codex's hook trust ------------------------------------------------

  test(
    "integration: an untrusted Codex install shows a warning; Re-trust clears it",
    async (app) => {
      const row = '[data-testid=integration-row][data-target="codex"]';
      await app.openSettings("agents");
      await waitFor(() => app.exists(row), 3000, "the rows");
      assertEquals(
        await app.exists(`${row} [data-testid=integration-warning]`),
        false,
        "not installed: no warning",
      );
      await app.click(`${row} [data-testid=integration-install]`);
      await waitFor(
        () => app.exists(`${row} [data-testid=integration-warning]`),
        3000,
        "the trust warning",
      );
      assertEquals(await app.attr(row, "data-trust"), "untrusted");
      const text = await app.eval(
        (s: string) => document.querySelector(s)?.textContent ?? "",
        `${row} [data-testid=integration-warning]`,
      );
      assert(text.includes("trusts none of"), text);
      await app.click(`${row} [data-testid=integration-retrust]`);
      await waitFor(
        async () =>
          !(await app.exists(`${row} [data-testid=integration-warning]`)),
        3000,
        "the warning gone",
      );
      assertEquals(await app.attr(row, "data-installed"), "true");
      assertEquals(await app.exists("[data-testid=integration-error]"), false);
    },
    { query: "codexTrust=untrusted" },
  );

  // ---- Passwords & passkeys -----------------------------------------------------------------

  test("passkeys: the tab lists Qutty's passkeys, deletes one after a confirmation, and has the offer switch", async (app) => {
    await app.openSettings("passkeys");
    const rows = () =>
      app.eval(() => document.querySelectorAll("[data-testid=passkey]").length);
    const offer = () =>
      app.eval(() =>
        document.querySelector<HTMLInputElement>(
          "[data-testid=setting-passkeys-offer]",
        )!.checked
      );
    await waitFor(async () => (await rows()) === 2, 3000, "the demo's two");
    assertStringIncludes(
      await textOf(app, "[data-testid=passkey]"),
      "example.com",
    );
    // Delete asks first; Keep leaves the passkey.
    await app.click("[data-testid=passkey-delete]");
    await waitFor(
      () => app.exists("[data-testid=passkey-delete-confirm]"),
      2000,
      "the confirmation",
    );
    assertEquals(await rows(), 2, "nothing is deleted before the confirmation");
    await app.click("[data-testid=passkey-delete-cancel]");
    await waitFor(
      async () => !(await app.exists("[data-testid=passkey-delete-confirm]")),
      2000,
      "the confirmation gone",
    );
    assertEquals(await rows(), 2);
    await app.click("[data-testid=passkey-delete]");
    await waitFor(
      () => app.exists("[data-testid=passkey-delete-confirm]"),
      2000,
      "the confirmation again",
    );
    await app.click("[data-testid=passkey-delete-confirm]");
    await waitFor(async () => (await rows()) === 1, 3000, "one passkey left");
    // The offer is on until turned off.
    assertEquals(await offer(), true);
    await app.click("[data-testid=setting-passkeys-offer]");
    await waitFor(async () => !(await offer()), 2000, "the offer off");
  });

  test("passwords: import a CSV, reveal only after a confirmation, delete after one", async (app) => {
    await app.openSettings("passkeys");
    const rows = () =>
      app.eval(() =>
        document.querySelectorAll("[data-testid=password]").length
      );
    await waitFor(async () => (await rows()) === 3, 3000, "the demo's three");
    // Two demo passwords share a value: the local reuse check marks both.
    assertEquals(
      await app.eval(() =>
        document.querySelectorAll("[data-testid=password-reused]").length
      ),
      2,
    );

    // Import: the fixture CSV through the page's file input (the demo's import path).
    const csv = Deno.readTextFileSync(
      new URL("../fixtures/passwords/edge.csv", import.meta.url),
    );
    await app.eval((text: string) => {
      const input = document.querySelector<HTMLInputElement>(
        "[data-testid=passwords-import-file]",
      )!;
      const dt = new DataTransfer();
      dt.items.add(
        new File([text], "Edge Passwords.csv", { type: "text/csv" }),
      );
      input.files = dt.files;
      // A real pick fires both (Denext's onChange listens to `input`); the handler clears the
      // input, so the second finds no file.
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, csv);
    await waitFor(
      () => app.exists("[data-testid=passwords-import-counts]"),
      3000,
      "the import preview",
    );
    assertStringIncludes(
      await textOf(app, "[data-testid=passwords-import-counts]"),
      "2 passwords found: 1 new · 1 updated · 0 already saved",
    );
    assertEquals(await rows(), 3, "nothing saved before Import");
    await app.click("[data-testid=passwords-import-commit]");
    await waitFor(async () => (await rows()) === 4, 3000, "the imported entry");
    assertStringIncludes(
      await app.eval(() =>
        [...document.querySelectorAll("[data-testid=password]")]
          .map((e) => e.textContent).join("|")
      ),
      "shop.example.net",
    );
    // The plain-text file: the offer to move it to the Trash.
    await app.click("[data-testid=passwords-import-trash]");
    await waitFor(
      () => app.exists("[data-testid=passwords-import-trashed]"),
      2000,
      "moved to the Trash",
    );

    // Reveal asks first; Cancel shows nothing.
    const first = "[data-testid=password]:first-child";
    await app.click(`${first} [data-testid=password-reveal]`);
    await waitFor(
      () => app.exists("[data-testid=password-confirm]"),
      2000,
      "the reveal confirmation",
    );
    assertEquals(await app.exists("[data-testid=password-value]"), false);
    await app.click("[data-testid=password-confirm-cancel]");
    await waitFor(
      async () => !(await app.exists("[data-testid=password-confirm]")),
      2000,
      "the confirmation gone",
    );
    assertEquals(await app.exists("[data-testid=password-value]"), false);
    await app.click(`${first} [data-testid=password-reveal]`);
    await waitFor(
      () => app.exists("[data-testid=password-confirm-ok]"),
      2000,
      "the confirmation again",
    );
    await app.click("[data-testid=password-confirm-ok]");
    await waitFor(
      () => app.exists("[data-testid=password-value]"),
      2000,
      "the value shown",
    );
    assert((await textOf(app, "[data-testid=password-value]")).length > 0);

    // Delete asks first too.
    await app.click(`${first} [data-testid=password-delete]`);
    await waitFor(
      () => app.exists("[data-testid=password-confirm-ok]"),
      2000,
      "the delete confirmation",
    );
    assertEquals(await rows(), 4, "nothing deleted before the confirmation");
    await app.click("[data-testid=password-confirm-ok]");
    await waitFor(async () => (await rows()) === 3, 3000, "one deleted");

    // Search narrows the list.
    await app.eval(() => {
      const el = document.querySelector<HTMLInputElement>(
        "[data-testid=passwords-search]",
      )!;
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!;
      setter.call(el, "shop");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await waitFor(async () => (await rows()) === 1, 2000, "one match");

    // The switch and the Never list.
    assertEquals(
      await app.eval(() =>
        document.querySelector<HTMLInputElement>(
          "[data-testid=setting-passwords-offer]",
        )!.checked
      ),
      true,
    );
    assertEquals(await app.exists("[data-testid=password-never]"), true);
  });
});
