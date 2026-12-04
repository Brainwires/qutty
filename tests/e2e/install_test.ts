// Install on demand (app/use-installer.ts, app/install-dialog.tsx), against the demo backend
// (lib/install-demo.ts: Claude Code and Codex installed, the other tools not; a fake installer that
// prints the command and a result, nothing downloaded or run; Hermes Agent's install fails): a
// not-installed tool stays in the `+` menu with an "Install…" hint and a tooltip naming its
// installer, picking it asks first, Cancel does nothing, Install opens a terminal tile running the
// official command and then the tool, and a failed install keeps its tile and offers the docs.

import { assert, assertEquals } from "@std/assert";
import { type App, chipIdSet, suite, waitFor } from "./harness.ts";
import { pickEntry, submenu } from "./launch_helpers.ts";

const DIALOG = "[data-testid=install-dialog]";
const item = (id: string) => `[data-testid=launch-item][data-id="${id}"]`;

/** The text of `selector`. */
function text(app: App, selector: string): Promise<string> {
  return app.eval(
    (s: string) => document.querySelector(s)?.textContent ?? "",
    selector,
  );
}

/** The chips that are not in `before`, once there are `count` of them. */
async function newChips(
  app: App,
  before: Set<string>,
  count: number,
): Promise<string[]> {
  return await waitFor(
    async () => {
      const ids = [...await chipIdSet(app)].filter((id) => !before.has(id));
      return ids.length >= count ? ids : null;
    },
    6000,
    `${count} new tile(s)`,
  );
}

suite("install", (test) => {
  test("a not-installed tool: listed with a hint; asking first; Cancel does nothing", async (app) => {
    const before = await chipIdSet(app);
    await app.click("[data-testid=bar-new-menu]");
    await app.click('[data-testid=launch-sub][data-sub="terminal"]');
    const sub = submenu("terminal");
    await waitFor(() => app.exists(`${sub} ${item("agent:agy")}`), 3000, "agy");
    // Installed: no hint. Not installed: the hint, flagged with its tool, the installer named.
    assertEquals(
      await app.attr(`${sub} ${item("agent:claude")}`, "data-install"),
      null,
    );
    assertEquals(
      await app.attr(`${sub} ${item("agent:agy")}`, "data-install"),
      "agy",
    );
    assert(
      await app.exists(
        `${sub} ${item("agent:agy")} [data-testid=launch-install]`,
      ),
    );
    assertEquals(
      await app.attr(`${sub} ${item("agent:agy")}`, "title"),
      "Not installed: click to install it with Google's Antigravity CLI installer",
    );
    // Picking it asks first, with the exact command and where it goes.
    await app.click(`${sub} ${item("agent:agy")}`);
    await waitFor(() => app.exists(DIALOG), 3000, "the install dialog");
    assertEquals(
      await text(app, "[data-testid=install-title]"),
      "Antigravity isn't installed",
    );
    assertEquals(
      (await text(app, "[data-testid=install-command]")).trim(),
      "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    );
    assert(
      (await text(app, "[data-testid=install-where]")).includes(
        "~/.local/bin/agy",
      ),
    );
    // Cancel: nothing opens, nothing is installed.
    await app.click("[data-testid=install-cancel]");
    await waitFor(async () => !(await app.exists(DIALOG)), 2000, "closed");
    await new Promise((r) => setTimeout(r, 300));
    assertEquals(await chipIdSet(app), before);
    await app.click("[data-testid=bar-new-menu]");
    await app.click('[data-testid=launch-sub][data-sub="terminal"]');
    assertEquals(
      await app.attr(`${sub} ${item("agent:agy")}`, "data-install"),
      "agy",
    );
    await app.press("Escape");
    await app.press("Escape");
  });

  test("Install: the command runs in a terminal tile, then the tool opens", async (app) => {
    const before = await chipIdSet(app);
    await pickEntry(app, "agent:agy");
    await waitFor(() => app.exists(DIALOG), 3000, "the install dialog");
    await app.click("[data-testid=install-confirm]");
    // Two tiles: the installer's (it stays, with its output) and Antigravity's.
    // (The bar's chip order is not creation order: each tile is found by what it shows.)
    const ids = await newChips(app, before, 2);
    const command =
      "$ curl -fsSL https://antigravity.google/cli/install.sh | bash";
    const texts = () => Promise.all(ids.map((id) => app.readTerminalText(id)));
    const installer = await waitFor(
      async () => ids[(await texts()).findIndex((t) => t.includes(command))],
      8000,
      "the installer's tile with its command",
    );
    await app.waitForText(installer, "✓ Antigravity installed");
    const agy = ids.find((id) => id !== installer)!;
    await app.waitForText(agy, "✻ Antigravity", 8000);
    assertEquals(await app.exists(DIALOG), false);
    // Found again: the menu lists it as installed now.
    await app.click("[data-testid=bar-new-menu]");
    await app.click('[data-testid=launch-sub][data-sub="terminal"]');
    await waitFor(
      async () =>
        (await app.attr(
          `${submenu("terminal")} ${item("agent:agy")}`,
          "data-install",
        )) === null,
      3000,
      "agy installed",
    );
    await app.press("Escape");
    await app.press("Escape");
  });

  test("a failed install keeps its tile and offers the install docs", async (app) => {
    const before = await chipIdSet(app);
    await pickEntry(app, "agent:hermes");
    await waitFor(() => app.exists(DIALOG), 3000, "the install dialog");
    await app.click("[data-testid=install-confirm]");
    const [installer] = await newChips(app, before, 1);
    await app.waitForText(installer, "✗ Hermes Agent install failed");
    await waitFor(
      async () =>
        (await text(app, "[data-testid=install-title]")) ===
          "Hermes Agent didn't install",
      3000,
      "the failure",
    );
    assert(await app.exists("[data-testid=install-docs]"));
    assert(
      (await text(app, "[data-testid=install-why]")).includes("code 1"),
    );
    await app.click("[data-testid=install-cancel]");
    await waitFor(async () => !(await app.exists(DIALOG)), 2000, "closed");
    // The installer's tile is still there; nothing else opened.
    await new Promise((r) => setTimeout(r, 300));
    assertEquals(
      [...await chipIdSet(app)].filter((id) => !before.has(id)),
      [installer],
    );
  });
});
