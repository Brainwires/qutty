// Settings → Companion → Tools (app/companion/tool-settings.tsx) against the demo backend: the
// section renders every tool in its group with the shipped defaults (the invasive ones off,
// write_tile on), a switch saves, answer_permission's mode and web_crawl's robots switch follow
// their tool, "Turn all on" and "Defaults" work and persist, and settings saved before this
// release load with every existing tool on.

import { assert, assertEquals } from "@std/assert";
import { type App, suite, waitFor } from "./harness.ts";
import {
  COMPANION_TOOL_CATALOG,
  DEFAULT_OFF,
  TOOL_GROUPS,
} from "../../lib/companion/tool-policy.ts";
import { SETTINGS_STORAGE_KEY } from "../../lib/workspace/store.ts";

const SECTION = "[data-testid=companion-tools]";
const toggle = (tool: string) =>
  `[data-testid=setting-companion-tool][data-tool="${tool}"]`;

/** Open Settings → Companion and wait for the Tools section. */
async function toolsSection(app: App): Promise<void> {
  await app.openSettings("companion");
  await waitFor(() => app.exists(SECTION), 3000, "the Tools section");
}

/** Every switch's state, by tool. */
function switches(app: App): Promise<Record<string, boolean>> {
  return app.eval(() =>
    Object.fromEntries(
      [
        ...document.querySelectorAll<HTMLInputElement>(
          "[data-testid=setting-companion-tool]",
        ),
      ].map((el) => [el.dataset.tool ?? "", el.checked]),
    )
  );
}

/** The saved switches (`undefined`: no tools saved yet). */
async function saved(app: App) {
  return (await app.settings()).companion.tools;
}

suite("companion tools", (test) => {
  test("the Tools section: every tool in its group, the shipped defaults", async (app) => {
    await toolsSection(app);
    const groups = await app.eval(() =>
      [...document.querySelectorAll<HTMLElement>(
        "[data-testid=companion-tool-group]",
      )]
        .map((g) => ({
          id: g.dataset.group,
          tools: [
            ...g.querySelectorAll<HTMLElement>("[data-testid=companion-tool]"),
          ]
            .map((t) => t.dataset.tool),
        }))
    );
    assertEquals(groups.map((g) => g.id), TOOL_GROUPS.map((g) => g.id));
    for (const g of groups) {
      assertEquals(
        g.tools,
        COMPANION_TOOL_CATALOG.filter((t) => t.group === g.id).map((t) =>
          t.name
        ),
      );
    }
    const on = await switches(app);
    assertEquals(Object.keys(on).length, COMPANION_TOOL_CATALOG.length);
    for (const t of COMPANION_TOOL_CATALOG) {
      assertEquals(on[t.name], !DEFAULT_OFF.includes(t.name), t.name);
    }
    assert(on.write_tile, "write_tile stays on");
    // The tool's own options follow it: off with it.
    assert(
      await app.eval(() =>
        [...document.querySelectorAll<HTMLButtonElement>(
          "[data-testid=setting-companion-permission-mode]",
        )].every((b) => b.disabled)
      ),
    );
    assert(
      await app.eval(() =>
        document.querySelector<HTMLInputElement>(
          "[data-testid=setting-companion-crawl-robots]",
        )!.disabled
      ),
    );
  });

  test("a switch saves; answer_permission's mode and web_crawl's robots switch", async (app) => {
    await toolsSection(app);
    await app.click(toggle("answer_permission"));
    await waitFor(
      async () => (await saved(app))?.on.answer_permission === true,
      2000,
      "answer_permission saved on",
    );
    await app.click(
      '[data-testid=setting-companion-permission-mode][data-value="auto"]',
    );
    await waitFor(
      async () => (await saved(app))?.permissionMode === "auto",
      2000,
      "Decide on its own saved",
    );
    await app.click(toggle("web_crawl"));
    await app.click("[data-testid=setting-companion-crawl-robots]");
    await waitFor(
      async () => {
        const t = await saved(app);
        return t?.on.web_crawl === true && t.crawlRobots === false;
      },
      2000,
      "web_crawl on, robots.txt ignored",
    );
    await app.click(toggle("read_screen"));
    await waitFor(
      async () => (await saved(app))?.on.read_screen === false,
      2000,
      "read_screen saved off",
    );
  });

  test("Turn all on, then Defaults; both persist across a reload", async (app) => {
    await toolsSection(app);
    await app.click("[data-testid=companion-tools-all-on]");
    await waitFor(
      async () => Object.values(await switches(app)).every(Boolean),
      2000,
      "every switch on",
    );
    await waitFor(
      async () => {
        const t = await saved(app);
        return !!t && COMPANION_TOOL_CATALOG.every((c) => t.on[c.name]);
      },
      2000,
      "all on saved",
    );
    await app.reload();
    await toolsSection(app);
    assert(Object.values(await switches(app)).every(Boolean));

    await app.click("[data-testid=companion-tools-defaults]");
    await waitFor(
      async () => {
        const on = await switches(app);
        return COMPANION_TOOL_CATALOG.every((t) =>
          on[t.name] === !DEFAULT_OFF.includes(t.name)
        );
      },
      2000,
      "the defaults back",
    );
    const t = await saved(app);
    assertEquals(t.permissionMode, "ask");
    assertEquals(t.crawlRobots, true);
    await app.reload();
    await toolsSection(app);
    const on = await switches(app);
    assertEquals(on.web_eval, false);
    assertEquals(on.close_tile, false);
  });

  test("settings saved before this release keep every existing tool on", async (app) => {
    // A 0.8.8 profile: companion settings without `tools`.
    await app.eval((key: string) => {
      localStorage.setItem(
        key,
        JSON.stringify({
          companion: { name: "Cutie", mode: "window", brain: true },
        }),
      );
    }, SETTINGS_STORAGE_KEY);
    await app.reload();
    await toolsSection(app);
    const on = await switches(app);
    for (const t of COMPANION_TOOL_CATALOG) {
      // Existing tools on; the new ones at their defaults.
      assertEquals(
        on[t.name],
        t.added ? !DEFAULT_OFF.includes(t.name) : true,
        t.name,
      );
    }
  });
});
