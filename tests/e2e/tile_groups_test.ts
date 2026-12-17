// Tile groups against the demo backend (docs/tile-groups.md): a group made from two chips' menus,
// collapsed and expanded from its label, renamed from its menu, a chip dragged out of it, and the
// group back after a relaunch (`?relaunch=1`: the demo's reload stands for one). A web tile's chip
// shows the title its header shows, and an icon (the demo's iframe engine reads no favicon: the
// globe).

import { assert, assertEquals } from "@std/assert";
import { type App, suite, waitFor } from "./harness.ts";
import { press } from "./pointer_helpers.ts";
import { tileSel } from "./ssh_helpers.ts";
import { openPageA, withPages } from "./web_helpers.ts";

const chipSel = (id: string) => `[data-testid=chip][data-id="${id}"]`;
const GROUP = "[data-testid=chip-group]";

/** Pick `action` in the menu a right click on `selector` opened. */
async function menuPick(
  app: App,
  selector: string,
  action: string,
): Promise<void> {
  await app.rightClick(selector);
  const item = `[data-testid=group-menu-item][data-action${action}]`;
  await waitFor(() => app.exists(item), 3000, `the menu item ${action}`);
  await app.click(item);
}

/** The ids of the chips shown inside the group. */
const members = (app: App) =>
  app.eval(
    (sel: string) =>
      [...document.querySelectorAll<HTMLElement>(`${sel} [data-testid=chip]`)]
        .map((el) => el.dataset.id!),
    GROUP,
  );

/** Make a group of `ids` from the chips' menus (Add to New Group…, then Add to Group). */
async function groupOf(app: App, ids: string[]): Promise<void> {
  await app.waitForChipTitles();
  await menuPick(app, chipSel(ids[0]), `="group-new"`);
  await waitFor(
    () => app.exists("[data-testid=group-name-input]"),
    3000,
    "the group's name question",
  );
  await app.click("[data-testid=group-name-save]");
  await waitFor(() => app.exists(GROUP), 3000, "the group in the bar");
  for (const id of ids.slice(1)) {
    await menuPick(app, chipSel(id), `^="group-add:"`);
  }
  await waitFor(
    async () => (await members(app)).length === ids.length,
    3000,
    `${ids.length} chips in the group`,
  );
}

suite("tile groups", (test) => {
  test("groups: made from chips, collapsed and expanded, renamed, a chip dragged out", async (app) => {
    const ids = await app.ensureTerminals(3);
    await groupOf(app, [ids[0], ids[1]]);
    assertEquals((await members(app)).sort(), [ids[0], ids[1]].sort());
    assertEquals(
      await app.eval(
        (s: string) => document.querySelector(s)!.textContent,
        `${GROUP} .chip-group-name`,
      ),
      "Group 1",
    );
    assertEquals(await app.attr(chipSel(ids[0]), "data-group") !== null, true);

    // Collapse: the members leave the bar and the layout; the label counts them.
    await app.focusChip(ids[2]);
    await app.click("[data-testid=chip-group-label]");
    await waitFor(
      async () => (await app.count("[data-testid=chip]")) === 1,
      3000,
      "only the ungrouped chip shown",
    );
    assertEquals(await app.attr(GROUP, "data-collapsed"), "true");
    assertEquals(
      await app.eval(() =>
        document.querySelector("[data-testid=chip-group-count]")?.textContent
      ),
      "2",
    );
    assertEquals(await app.focusedId(), ids[2]);
    await app.assertLayoutMatches();

    // Expand: both come back; the focus stays.
    await app.click("[data-testid=chip-group-label]");
    await waitFor(
      async () => (await app.count("[data-testid=chip]")) === 3,
      3000,
      "every chip back",
    );
    assertEquals((await members(app)).length, 2);
    assertEquals(await app.focusedId(), ids[2]);
    await app.assertLayoutMatches();

    // Rename from the label's menu.
    await menuPick(app, "[data-testid=chip-group-label]", `="group-rename"`);
    await waitFor(
      () =>
        app.eval(() =>
          document.activeElement ===
            document.querySelector("[data-testid=group-name-input]")
        ),
      3000,
      "the name field focused",
    );
    await app.page.keyboard.type("Work");
    await app.click("[data-testid=group-name-save]");
    await waitFor(
      async () =>
        (await app.eval(
          (s: string) => document.querySelector(s)?.textContent,
          `${GROUP} .chip-group-name`,
        )) ===
          "Work",
      3000,
      "the group renamed",
    );

    // Drag a member's chip to the empty end of the strip: it leaves the group.
    const from = (await app.rectOf(chipSel(ids[1])))!;
    const strip = (await app.rectOf("[data-testid=chips]"))!;
    const p = press(app, from.x + from.width / 2, from.y + from.height / 2);
    await p.down();
    await p.moveTo(strip.right - 6, from.y + from.height / 2, 10);
    await p.up();
    await waitFor(
      async () => (await app.attr(chipSel(ids[1]), "data-group")) === null,
      3000,
      "the chip out of the group",
    );
    assertEquals(await members(app), [ids[0]]);
    app.assertNoErrors();
  });

  test(
    "groups: a relaunch brings a collapsed group back",
    async (app) => {
      const ids = await app.ensureTerminals(3);
      await groupOf(app, [ids[0], ids[1]]);
      await app.focusChip(ids[2]);
      await app.click("[data-testid=chip-group-label]");
      await waitFor(
        async () => (await app.count("[data-testid=chip]")) === 1,
        3000,
        "the group collapsed",
      );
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
      await app.focusChip(ids[2]);
      // Let the snapshot save (it is debounced).
      await new Promise((r) => setTimeout(r, 800));

      await app.reload();
      await waitFor(
        async () => (await app.attr(GROUP, "data-collapsed")) === "true",
        5000,
        "the collapsed group back",
      );
      assertEquals(await app.count("[data-testid=chip]"), 1);
      await app.click("[data-testid=chip-group-label]");
      await waitFor(
        async () => (await members(app)).length === 2,
        5000,
        "its two tiles back",
      );
      assertEquals((await members(app)).sort(), [ids[0], ids[1]].sort());
      assertEquals(
        await app.eval(
          (s: string) => document.querySelector(s)?.textContent,
          `${GROUP} .chip-group-name`,
        ),
        "Group 1",
      );
    },
    { query: "relaunch=1" },
  );

  test("groups: a web tile's chip shows its title and an icon", async (app) => {
    await withPages(async (pages) => {
      const { term, web } = await openPageA(app, pages);
      const header = await app.eval(
        (sel: string) => document.querySelector(sel)!.textContent,
        `${tileSel(web)} [data-testid=tile-title]`,
      );
      await waitFor(
        async () =>
          (await app.eval(
            (sel: string) => document.querySelector(sel)?.textContent,
            `${chipSel(web)} .chip-title`,
          )) === header,
        3000,
        "the chip's title",
      );
      assert(await app.exists(`${chipSel(web)} [data-testid=chip-icon]`));
      assert(!(await app.exists(`${chipSel(term)} [data-testid=chip-icon]`)));
    });
  });
});
