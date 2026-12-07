// Moving a tile to another window by its header's menu ("Move to Window"): two pages of the demo
// opened with `?peers=<name>` are each other's windows (lib/demo-windows.ts). The tile leaves its
// page without its terminal being killed and arrives in the other one, focused, with its output
// redrawn and its shell still answering. A Coding tile moves with its session still running: a
// turn under way finishes in the other window, and a permission card that was open is answered
// there. (The cross-window drag needs real windows: its geometry and the app process's side are
// unit-tested, tests/tile_move_test.ts and tests/tile_move_agent_test.ts.)

import { assert, assertEquals } from "@std/assert";
import { type App, suite, waitFor } from "./harness.ts";
import { openAgent, prompt } from "./agent_helpers.ts";
import { tileSel } from "./ssh_helpers.ts";

/**
 * Right-click tile `id`'s header (its title) to open its menu. The tile must be shown (a tile
 * that just entered, or arrived from another window, starts at 0.96 scale and grows into place)
 * and still: a point measured mid-growth lands below the header once it settles, in the
 * terminal, which has no such menu. `App.rightClick` waits for that and checks where it landed.
 */
async function openHeaderMenu(app: App, id: string): Promise<void> {
  await app.rightClick(
    `[data-testid=tile][data-id="${id}"][data-phase=shown] [data-testid=tile-title]`,
  );
}

/**
 * Right-click Coding tile `id`'s header to open its menu: on its backend's name (its title is an
 * input, which keeps its own context menu), once the tile is shown and still.
 */
async function openAgentHeaderMenu(app: App, id: string): Promise<void> {
  await app.rightClick(
    `[data-testid=tile][data-id="${id}"][data-phase=shown] [data-testid=agent-backend]`,
  );
}

/** The Coding tile a page has (the first), once it is there. */
function agentTileIn(app: App, timeout = 5000): Promise<string> {
  return waitFor(
    () =>
      app.eval(() =>
        document.querySelector<HTMLElement>(
          "[data-testid=tile][data-agent-tile=true]",
        )?.dataset.id ?? null
      ),
    timeout,
    "a Coding tile",
  );
}

/** Wait for the `n`-th turn footer in Coding tile `id`; its outcome. */
function waitForFooter(app: App, id: string, n = 1): Promise<string> {
  return waitFor(
    () =>
      app.eval(
        (s: string, k: number) => {
          const all = document.querySelectorAll<HTMLElement>(
            `${s} [data-testid=agent-footer]`,
          );
          return all.length >= k ? all[k - 1].dataset.outcome ?? null : null;
        },
        tileSel(id),
        n,
      ),
    10_000,
    `turn ${n} to end`,
  );
}

/** The prompts shown in Coding tile `id`, top to bottom. */
function userTexts(app: App, id: string): Promise<string[]> {
  return app.eval(
    (s: string) =>
      [...document.querySelectorAll(`${s} .agent-user-text`)].map((e) =>
        e.textContent ?? ""
      ),
    tileSel(id),
  );
}

/** Move tile `id` of `app` to the window `action` names (`move:demo-<name>`), by its menu. */
async function moveAgentTile(
  app: App,
  id: string,
  action: string,
): Promise<void> {
  await openAgentHeaderMenu(app, id);
  assertEquals(await menuActions(app), [action]);
  await app.click(`[data-testid=tile-move-menu-item][data-action="${action}"]`);
  await waitFor(
    async () => !(await tileIds(app)).includes(id),
    5000,
    "the Coding tile gone from the first window",
  );
}

/** The tile ids of a page, in creation order. */
function tileIds(app: App): Promise<string[]> {
  return app.eval(() =>
    [...document.querySelectorAll<HTMLElement>("[data-testid=tile]")].map((
      el,
    ) => el.dataset.id!)
  );
}

/** The actions of the open "Move to Window" menu. */
async function menuActions(app: App): Promise<string[]> {
  try {
    await waitFor(
      () => app.exists("[data-testid=tile-move-menu]"),
      3000,
      "the Move to Window menu",
    );
  } catch (err) {
    // Say what the page saw: its tiles (phase, focus, rect), what is under each title's middle,
    // and its last presses.
    const tiles = await app.eval(() =>
      [...document.querySelectorAll<HTMLElement>("[data-testid=tile]")].map(
        (el) => {
          const r = el.getBoundingClientRect();
          const t = el.querySelector("[data-testid=tile-title]")
            ?.getBoundingClientRect();
          const under = t
            ? document.elementFromPoint(t.x + t.width / 2, t.y + t.height / 2)
            : null;
          return `${el.dataset.id} phase=${el.dataset.phase} focused=${el.dataset.focused} rect=${
            [r.x, r.y, r.width, r.height].map(Math.round).join(",")
          } under-title=${
            under
              ? `${under.tagName.toLowerCase()}.${
                [...under.classList].join(".")
              }`
              : "nothing"
          }`;
        },
      )
    ).catch((e) => [`(no tiles: ${e})`]);
    const trace = await app.pageTrace();
    throw new Error(
      `${(err as Error).message}\n  tiles:\n    ${
        tiles.join("\n    ")
      }\n  page trace:\n    ${trace.join("\n    ")}`,
    );
  }
  const actions = await app.eval(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "[data-testid=tile-move-menu-item]",
      ),
    ].map((el) => el.dataset.action!)
  );
  // The tile group items (Add to New Group…, …) come before the moves; they are
  // tests/e2e/tile_groups_test.ts's.
  assert(actions.includes("group-new"), "the header menu offers a new group");
  return actions.filter((a) => !a.startsWith("group-"));
}

suite("tile move", (test) => {
  test(
    "tile move: Move to Window takes a tile and its running shell to the other window",
    async (app) => {
      const peer = await app.openPeer("peers=B");
      try {
        await app.page.bringToFront();
        const ids = await app.ensureTerminals(2);
        const moving = ids[1];
        await app.run(moving, "cd /tmp");
        await app.run(moving, "echo before-the-move");
        const peerBefore = await tileIds(peer);
        assertEquals(peerBefore.length, 1);

        // The header's menu lists the other window.
        await openHeaderMenu(app, moving);
        assertEquals(await menuActions(app), ["source-control", "move:demo-B"]);
        await app.click(
          '[data-testid=tile-move-menu-item][data-action="move:demo-B"]',
        );

        // It leaves this window: its terminal was not killed, the other tile is focused.
        await waitFor(
          async () => !(await tileIds(app)).includes(moving),
          5000,
          "the tile gone from the first window",
        );
        assertEquals(await app.kills(), []);
        assertEquals(await app.focusedId(), ids[0]);

        // It arrives in the other one, focused, with its output and its shell's state.
        await peer.page.bringToFront();
        const arrived = await waitFor(
          async () => {
            const now = await tileIds(peer);
            return now.length === 2
              ? now.find((id) => !peerBefore.includes(id))
              : null;
          },
          5000,
          "the tile in the second window",
        );
        await waitFor(
          async () => (await peer.focusedId()) === arrived,
          3000,
          "the arrived tile focused",
        );
        assert(
          (await peer.readTerminalText(arrived)).includes("before-the-move"),
          "its output is redrawn",
        );
        const pwd = await peer.run(arrived, "pwd");
        assert(pwd.includes("/tmp"), `its shell kept its folder: ${pwd}`);
        const after = await peer.run(arrived, "echo after-the-move");
        assert(after.includes("after-the-move"), "its shell answers");
        assertEquals(await peer.kills(), []);
        peer.assertNoErrors();
      } finally {
        await peer.page.close();
      }
    },
    { query: "peers=A" },
  );

  test(
    "tile move: the menu lists no window when there is none, and moving back works",
    async (app) => {
      // Alone: a right click on a header lists no window (no other window, no tear-off in the
      // demo), only the terminal's own "Source Control for This Folder".
      const [only] = await app.ensureTerminals(1);
      await openHeaderMenu(app, only);
      assertEquals(await menuActions(app), ["source-control"]);
      await app.press("Escape");
      await waitFor(
        async () => !(await app.exists("[data-testid=tile-move-menu]")),
        3000,
        "the menu closed",
      );

      const peer = await app.openPeer("peers=D");
      try {
        await app.page.bringToFront();
        await app.ensureTerminals(2);
        const moving = (await tileIds(app))[1];
        await openHeaderMenu(app, moving);
        assertEquals(await menuActions(app), ["source-control", "move:demo-D"]);
        await app.click(
          '[data-testid=tile-move-menu-item][data-action="move:demo-D"]',
        );
        const arrived = await waitFor(
          async () => (await tileIds(peer))[1],
          5000,
          "the tile in the second window",
        );
        await peer.page.bringToFront();
        await peer.run(arrived, "echo went-over");
        // And back again, to the first window.
        await openHeaderMenu(peer, arrived);
        assertEquals(await menuActions(peer), [
          "source-control",
          "move:demo-C",
        ]);
        await peer.click(
          '[data-testid=tile-move-menu-item][data-action="move:demo-C"]',
        );
        await app.page.bringToFront();
        const back = await waitFor(
          async () => {
            const now = await tileIds(app);
            return now.length === 2 ? now[1] : null;
          },
          5000,
          "the tile back in the first window",
        );
        assert((await app.readTerminalText(back)).includes("went-over"));
        assertEquals((await tileIds(peer)).length, 1);
        peer.assertNoErrors();
      } finally {
        await peer.page.close();
      }
    },
    { query: "peers=C" },
  );

  test(
    "tile move: a Coding tile moves mid-turn with its session; the turn completes in the other window",
    async (app) => {
      const peer = await app.openPeer("peers=F");
      try {
        await app.page.bringToFront();
        const id = await openAgent(app);
        await prompt(app, id, "slow plan");
        await waitFor(
          () => app.exists(`${tileSel(id)} [data-testid=agent-working]`),
          3000,
          "the turn under way",
        );
        const peerBefore = await tileIds(peer);

        await moveAgentTile(app, id, "move:demo-F");
        // The source window lost it, and nothing of it is left there.
        assert(!(await app.exists("[data-testid=tile][data-agent-tile=true]")));
        assertEquals(await app.kills(), []);

        // It arrives in the other window, focused, still working on the same turn.
        await peer.page.bringToFront();
        const arrived = await agentTileIn(peer);
        assert(!peerBefore.includes(arrived));
        await waitFor(
          async () => (await peer.focusedId()) === arrived,
          3000,
          "the arrived Coding tile focused",
        );
        assertEquals(await waitForFooter(peer, arrived), "done");
        // One turn, one prompt: it was neither restarted nor sent again.
        assertEquals(await userTexts(peer, arrived), ["slow plan"]);
        assertEquals(
          await peer.count(`${tileSel(arrived)} [data-testid=agent-footer]`),
          1,
        );
        // Its session still takes prompts from here.
        await prompt(peer, arrived, "hello again");
        assertEquals(await waitForFooter(peer, arrived, 2), "done");
        assertEquals(await userTexts(peer, arrived), [
          "slow plan",
          "hello again",
        ]);
        peer.assertNoErrors();
      } finally {
        await peer.page.close();
      }
    },
    { query: "peers=E" },
  );

  test(
    "tile move: a Coding tile with an open permission card is answered in the other window",
    async (app) => {
      const peer = await app.openPeer("peers=H");
      try {
        await app.page.bringToFront();
        const id = await openAgent(app);
        await prompt(app, id, "change the greeting in notes.md");
        await waitFor(
          () => app.exists(`${tileSel(id)} [data-testid=agent-allow]`),
          5000,
          "the permission card",
        );

        await moveAgentTile(app, id, "move:demo-H");
        assert(!(await app.exists("[data-testid=tile][data-agent-tile=true]")));

        // The card came along, open; answered here, the agent goes on and finishes.
        await peer.page.bringToFront();
        const arrived = await agentTileIn(peer);
        await waitFor(
          () => peer.exists(`${tileSel(arrived)} [data-testid=agent-allow]`),
          5000,
          "the permission card in the other window",
        );
        await peer.click(`${tileSel(arrived)} [data-testid=agent-allow]`);
        assertEquals(await waitForFooter(peer, arrived), "done");
        const edits = await peer.eval(
          (s: string) =>
            [...document.querySelectorAll<HTMLElement>(
              `${s} [data-testid=agent-tool][data-tool=Edit]`,
            )].map((e) => e.dataset.status),
          tileSel(arrived),
        );
        assertEquals(edits, ["done"]);
        assert(
          !(await peer.exists(`${tileSel(arrived)} [data-testid=agent-allow]`)),
        );
        // The source window never got it back.
        assert(!(await app.exists("[data-testid=tile][data-agent-tile=true]")));
        peer.assertNoErrors();
      } finally {
        await peer.page.close();
      }
    },
    { query: "peers=G" },
  );
});
