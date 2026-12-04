// Shared helpers for the agent hub and companion e2e suites (not a test module itself).

import { type App, waitFor } from "./harness.ts";
import { pickEntry, pickInSub } from "./launch_helpers.ts";
import { tileSel } from "./ssh_helpers.ts";

/** Start `agent:<name>` from the `+` menu's Terminal submenu; the new tile's id once it greeted. */
export async function launchAgent(app: App, name: string): Promise<string> {
  const before = new Set((await app.chips()).map((c) => c.id));
  await pickEntry(app, `agent:${name}`);
  const id = await waitFor(
    async () => {
      const f = await app.focusedId();
      return f && !before.has(f) ? f : null;
    },
    5000,
    `the ${name} tile`,
  );
  await app.waitForText(id, "/help for commands");
  return id;
}

/** Right-click the middle of tile `id`'s header (again, while it takes) until `item` shows. */
export async function tileMenuWith(
  app: App,
  id: string,
  item: string,
): Promise<void> {
  await waitFor(
    async () => {
      if (await app.exists(item)) return true;
      const head = await app.eval((sel: string) => {
        const box = document.querySelector(sel)?.getBoundingClientRect();
        return box ? [box.x + box.width / 2, box.y + box.height / 2] : null;
      }, `[data-testid=tile][data-id="${id}"] .tile-head`);
      if (!head) return false;
      await app.page.mouse.move(head[0], head[1]);
      await app.page.mouse.down({ button: "right" });
      await app.page.mouse.up({ button: "right" });
      await new Promise((r) => setTimeout(r, 300));
      return await app.exists(item);
    },
    5000,
    `${item} in ${id}'s header menu`,
  );
}

/**
 * Open Coding → Claude Code (or `item`, another backend's) from the + menu in `cwd`; the new
 * tile's id, once focused.
 */
export async function openAgent(
  app: App,
  cwd = "~/project",
  item = "launch-agent-chat",
): Promise<string> {
  await pickInSub(app, "coding", `[data-testid=${item}]`);
  await waitFor(
    () => app.exists("[data-testid=agent-launch-cwd]"),
    3000,
    "the folder question",
  );
  await app.eval((v: string) => {
    const el = document.querySelector<HTMLInputElement>(
      "[data-testid=agent-launch-cwd]",
    )!;
    el.value = v;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, cwd);
  await app.click("[data-testid=agent-launch-open]");
  const id = await waitFor(
    () =>
      app.eval(() =>
        document.querySelector<HTMLElement>(
          "[data-testid=tile][data-agent-tile=true][data-focused=true]",
        )?.dataset.id ?? null
      ),
    5000,
    "a focused agent tile",
  );
  // Its session opened (the prompt box is enabled) and has the keyboard.
  await waitFor(
    () =>
      app.eval((s: string) => {
        const el = document.querySelector<HTMLTextAreaElement>(s);
        return !!el && !el.disabled && document.activeElement === el;
      }, `${tileSel(id)} [data-testid=agent-input]`),
    5000,
    "the prompt box to take the keyboard",
  );
  return id;
}

/** Type `text` into agent tile `id`'s prompt box and press Enter. */
export async function prompt(
  app: App,
  id: string,
  text: string,
): Promise<void> {
  await app.eval((s: string) => {
    document.querySelector<HTMLTextAreaElement>(s)!.focus();
  }, `${tileSel(id)} [data-testid=agent-input]`);
  await app.page.keyboard.type(text);
  await app.press("Enter");
}
