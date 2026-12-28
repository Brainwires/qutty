// Dragging the companion to another corner against the demo backend
// (app/companion/use-companion-drag.ts): a drag past the threshold moves the overlay with the
// pointer and snaps it to the nearest corner on release, saved as Settings → Companion → Corner,
// without the click that would open the chat; a press that barely moves is still a click; a drag
// that ends where it began snaps back.
//
// In its dock over a web tile (`/companion/dock`; a browser page has no native web view, so no
// dock): the dock's own page, with the demo standing in for the hub (`window.__e2eDock`) and the
// test for the window a drag moves (`window.__e2eWindow`). In each corner the hub names, a drag
// moves the window with the pointer and its drop goes to the hub as the point the companion was
// held by (where the workspace window snaps it to a corner: tests/companion_dock_test.ts), never as
// a click; a click still opens the chat and drops nothing.

import { assert, assertEquals } from "@std/assert";
import { type App, suite, waitFor } from "./harness.ts";
import { pickLook } from "./look_helpers.ts";
import { press } from "./pointer_helpers.ts";
import type { CompanionCorner } from "../../lib/companion/protocol.ts";

const OVERLAY = "[data-testid=companion-overlay]";
const POKE = "[data-testid=companion-poke]";
const INPUT = "[data-testid=companion-chat-input]";

/** Wait until the companion has sprung up and stands idle. */
function landed(app: App) {
  return waitFor(
    async () =>
      ["idle", "blink"].includes(
        await app.attr(OVERLAY, "data-companion-state") ?? "",
      ),
    3000,
    "The companion landed",
  );
}

/** The centre of the companion's face, and the overlay's insets from the tile area's edges. */
function where(app: App) {
  return app.eval(
    (o: string, p: string) => {
      const overlay = document.querySelector<HTMLElement>(o)!;
      const r = overlay.getBoundingClientRect();
      const c = overlay.offsetParent!.getBoundingClientRect();
      const face = overlay.querySelector(p)!.getBoundingClientRect();
      return {
        x: face.left + face.width / 2,
        y: face.top + face.height / 2,
        left: Math.round(r.left - c.left),
        top: Math.round(r.top - c.top),
        right: Math.round(c.right - r.right),
        bottom: Math.round(c.bottom - r.bottom),
        translate: overlay.style.translate,
      };
    },
    OVERLAY,
    POKE,
  );
}

suite("companion drag", (test) => {
  test("drag the companion from the bottom right to the top left: it snaps there and the corner is saved; no chat", async (app) => {
    await landed(app);
    assertEquals(await app.attr(OVERLAY, "data-corner"), "bottom-right");
    const start = await where(app);
    const hand = press(app, start.x, start.y);
    await hand.down();
    await hand.moveTo(start.x - 300, start.y - 200, 8);
    // Mid-drag: the overlay follows the pointer.
    assertEquals(await app.attr(OVERLAY, "data-dragging"), "true");
    const mid = await where(app);
    assert(
      Math.abs(mid.x - (start.x - 300)) < 2 &&
        Math.abs(mid.y - (start.y - 200)) < 2,
      `followed the pointer: ${JSON.stringify(mid)}`,
    );
    await hand.moveTo(60, 60, 8);
    await hand.up();
    await waitFor(
      async () => (await app.attr(OVERLAY, "data-corner")) === "top-left",
      2000,
      "The companion in the top left",
    );
    const end = await where(app);
    assertEquals(end.translate, "", "no offset once it snapped");
    assert(end.left >= 0 && end.left < 30, `left inset ${end.left}`);
    assert(end.top >= 0 && end.top < 30, `top inset ${end.top}`);
    assertEquals(await app.attr(OVERLAY, "data-dragging"), null);
    assertEquals((await app.settings()).companion.corner, "top-left");
    await new Promise((r) => setTimeout(r, 200));
    assertEquals(await app.exists(INPUT), false, "the drag is not a click");

    // A plain click still opens the chat, from the new corner.
    await app.click(POKE);
    await waitFor(() => app.exists(INPUT), 2000, "the chat box");
  });

  test("a press that moves a few pixels is a click; a drag back to the same corner snaps back", async (app) => {
    await landed(app);
    const start = await where(app);
    const nudge = press(app, start.x, start.y);
    await nudge.down();
    await nudge.moveTo(start.x + 3, start.y - 2, 2);
    await nudge.up();
    await waitFor(() => app.exists(INPUT), 2000, "the chat box");
    assertEquals(await app.attr(OVERLAY, "data-corner"), "bottom-right");

    // Out and back: still the bottom right, the overlay where it was, the chat still open.
    const hand = press(app, start.x, start.y);
    await hand.down();
    await hand.moveTo(start.x - 120, start.y - 40, 5);
    assertEquals(await app.attr(OVERLAY, "data-dragging"), "true");
    await hand.moveTo(start.x - 10, start.y, 5);
    await hand.up();
    await waitFor(
      async () => (await app.attr(OVERLAY, "data-dragging")) === null,
      2000,
      "the drag over",
    );
    const after = await where(app);
    assertEquals(await app.attr(OVERLAY, "data-corner"), "bottom-right");
    assertEquals(after.translate, "");
    assertEquals([after.right, after.bottom], [start.right, start.bottom]);
    await new Promise((r) => setTimeout(r, 200));
    assertEquals(await app.exists(INPUT), true, "the drag did not poke");
    assertEquals((await app.settings()).companion.corner, "bottom-right");
  });

  test("in its dock over a web tile, in each corner: the window follows the drag and the drop goes to the hub; a click still chats", async (app) => {
    await app.page.goto(`${app.origin}/companion/dock/?pty=demo&test=1`, {
      waitUntil: "load",
    });
    const sel = `[data-testid=companion-dock] ${OVERLAY}`;
    await waitFor(() => app.exists(sel), 5000, "the dock's companion");
    // The window a drag moves: where it is, and every move asked of it.
    await app.eval(() => {
      const win = {
        bounds: { x: 1000, y: 400, width: 260, height: 440 },
        moves: [] as [number, number][],
        getWindowState() {
          return Promise.resolve({ bounds: win.bounds });
        },
        setWindowPosition(x: number, y: number) {
          win.moves.push([x, y]);
          return Promise.resolve();
        },
      };
      (globalThis as { __e2eWindow?: unknown }).__e2eWindow = win;
    });
    const dock = (corner: CompanionCorner) =>
      app.eval((c: string) => {
        const g = globalThis as unknown as {
          __e2eDock: { show(s: { corner: string }): void };
        };
        g.__e2eDock.show({ corner: c });
      }, corner);
    const drops = () =>
      app.eval(() =>
        (globalThis as unknown as {
          __e2eDock: { drops: { x: number; y: number }[] };
        }).__e2eDock.drops.length
      );
    const lastDrop = () =>
      app.eval(() =>
        (globalThis as unknown as {
          __e2eDock: { drops: { x: number; y: number }[] };
        }).__e2eDock.drops.at(-1) ?? null
      );
    const lastMove = () =>
      app.eval(() =>
        (globalThis as unknown as {
          __e2eWindow: { moves: [number, number][] };
        }).__e2eWindow.moves.at(-1) ?? null
      );
    const face = () =>
      app.eval((p: string) => {
        const r = document.querySelector(p)!.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, POKE);

    // Shown (the hub says so once its page is up; asked until the page listens).
    await waitFor(
      async () => {
        await dock("bottom-right");
        return (await app.attr(
          "[data-testid=companion-dock]",
          "data-dock-hidden",
        )) === null;
      },
      5000,
      "the dock shown",
    );
    await landed(app);

    const corners: CompanionCorner[] = [
      "bottom-right",
      "top-left",
      "bottom-left",
      "top-right",
    ];
    let dropped = 0;
    for (const corner of corners) {
      // The hub names the corner (Settings, or the last drop): the dock draws the companion there.
      await dock(corner);
      await waitFor(
        async () => (await app.attr(sel, "data-corner")) === corner,
        2000,
        `the companion drawn in the ${corner}`,
      );
      const start = await face();
      // Towards the middle of the page, whichever corner it is in.
      const dx = corner.endsWith("right") ? -240 : 240;
      const dy = corner.startsWith("bottom") ? -160 : 160;
      const hand = press(app, start.x, start.y);
      await hand.down();
      await hand.moveTo(start.x + dx, start.y + dy, 8);
      assertEquals(await app.attr(sel, "data-dragging"), "true", corner);
      // The window follows the pointer; the companion stays put in it.
      await waitFor(
        async () => {
          const at = await lastMove();
          return at !== null && Math.abs(at[0] - (1000 + dx)) <= 1 &&
            Math.abs(at[1] - (400 + dy)) <= 1;
        },
        2000,
        `the window moved with the pointer (${corner})`,
      );
      assertEquals(
        await app.eval(
          (o: string) =>
            document.querySelector<HTMLElement>(o)!.style.translate,
          sel,
        ),
        "",
      );
      await hand.up();
      // Dropped: the hub hears where the companion was held, in the page.
      dropped++;
      await waitFor(
        async () => (await drops()) === dropped,
        2000,
        `the drop sent (${corner})`,
      );
      const at = await lastDrop();
      assert(
        at !== null && Math.abs(at.x - start.x) <= 1 &&
          Math.abs(at.y - start.y) <= 1,
        `held where it was pressed: ${JSON.stringify(at)} vs ${
          JSON.stringify(start)
        }`,
      );
      await waitFor(
        async () => (await app.attr(sel, "data-dragging")) === null,
        2000,
        "the drag over",
      );
      await new Promise((r) => setTimeout(r, 200));
      assertEquals(await app.exists(INPUT), false, "the drag is not a click");
    }

    // Dragging by the glass card's edge (outside the companion face) moves the dock too.
    await app.eval(() => {
      const g = globalThis as unknown as {
        __e2eDock: { show(s: Record<string, unknown>): void };
      };
      g.__e2eDock.show({
        corner: "bottom-right",
        frame: { width: 260, height: 440 },
      });
    });
    await waitFor(
      () => app.exists("[data-testid=companion-glass][data-placed]"),
      2000,
      "dock glass card placed",
    );
    const glassEdge = await app.eval(() => {
      const g = document.querySelector<HTMLElement>(
        "[data-testid=companion-glass]",
      )!;
      const r = g.getBoundingClientRect();
      return { x: r.left + 4, y: r.top + r.height / 2 };
    });
    const ghand = press(app, glassEdge.x, glassEdge.y);
    await ghand.down();
    await ghand.moveTo(glassEdge.x - 180, glassEdge.y - 120, 6);
    assertEquals(await app.attr(sel, "data-dragging"), "true", "glass drag");
    await ghand.up();
    dropped++;
    await waitFor(
      async () => (await drops()) === dropped,
      2000,
      "glass drag sent a drop",
    );
    await waitFor(
      async () => (await app.attr(sel, "data-dragging")) === null,
      2000,
      "glass drag over",
    );

    // A click (no drag) still opens the chat, and drops nothing.
    await app.click(POKE);
    await waitFor(() => app.exists(INPUT), 2000, "the chat box");
    assertEquals(await drops(), dropped);
  });

  test("CLI tiles: companion sits on a glass card with breathing room and can be dragged by the card", async (app) => {
    await landed(app);
    await waitFor(
      () => app.exists(`${OVERLAY} [data-testid=companion-glass][data-placed]`),
      2000,
      "the in-window glass card placed",
    );
    const start = await where(app);
    assert(start.bottom >= 14, `not smashed to bottom: ${start.bottom}`);
    const edge = await app.eval((o: string) => {
      const g = document.querySelector<HTMLElement>(
        `${o} [data-testid=companion-glass]`,
      )!;
      const r = g.getBoundingClientRect();
      return { x: r.left + 4, y: r.top + r.height / 2 };
    }, OVERLAY);
    const hand = press(app, edge.x, edge.y);
    await hand.down();
    await hand.moveTo(60, start.y, 8);
    assertEquals(await app.attr(OVERLAY, "data-dragging"), "true");
    await hand.up();
    await waitFor(
      async () => (await app.attr(OVERLAY, "data-corner")) === "bottom-left",
      2000,
      "snapped to bottom-left via glass card drag",
    );
    assertEquals((await app.settings()).companion.corner, "bottom-left");
    assertEquals(await app.exists(INPUT), false, "card drag did not open chat");

    // Wide looks (Puppy's floppy ears) and the status dot stay cleanly inside the glass card.
    await pickLook(app, "puppy");
    await waitFor(
      () =>
        app.eval((o: string) => {
          const g = document.querySelector<HTMLElement>(
            `${o} [data-testid=companion-glass][data-placed]`,
          );
          const bead = document.querySelector<SVGGElement>(
            `${o} .companion-puppy`,
          );
          const status = document.querySelector<HTMLElement>(
            `${o} [data-testid=companion-status]`,
          );
          if (!g || !bead || !status) return false;
          const gr = g.getBoundingClientRect();
          const br = bead.getBoundingClientRect();
          const sr = status.getBoundingClientRect();
          const hit = document.elementFromPoint(
            sr.left + sr.width / 2,
            sr.top + sr.height / 2,
          );
          return gr.left <= br.left - 4 &&
            gr.right >= br.right + 4 &&
            gr.right >= sr.right + 4 &&
            gr.top <= br.top - 4 &&
            gr.bottom >= br.bottom + 4 &&
            hit === status &&
            getComputedStyle(status).cursor === "default";
        }, OVERLAY),
      3000,
      "glass card encloses Puppy ears and status dot (hoverable without grab cursor)",
    );

    // Head tilt / ear animations must never cause the glass card to flicker narrower.
    const stable = await app.eval((o: string) => {
      const g = document.querySelector<HTMLElement>(
        `${o} [data-testid=companion-glass]`,
      )!;
      const before = g.getBoundingClientRect();
      const head = document.querySelector<SVGGElement>(
        `${o} .companion-head`,
      )!;
      const ear = document.querySelector<SVGPathElement>(
        `${o} .companion-puppy-ear.is-left`,
      )!;
      head.style.rotate = "8deg";
      ear.style.transform = "rotate(7deg)";
      // Force a full re-layout pass of the glass card while tilted/wiggling.
      const probe = document.createElement("span");
      document.querySelector(o)!.appendChild(probe);
      probe.remove();
      head.dispatchEvent(new Event("transitionend", { bubbles: true }));
      ear.dispatchEvent(new Event("animationend", { bubbles: true }));
      return {
        before: { left: before.left, width: before.width },
        after: {
          left: g.getBoundingClientRect().left,
          width: g.getBoundingClientRect().width,
        },
      };
    }, OVERLAY);
    assert(
      Math.abs(stable.after.width - stable.before.width) < 0.5 &&
        Math.abs(stable.after.left - stable.before.left) < 0.5,
      `glass card flickered during tilt/ear wiggle: ${JSON.stringify(stable)}`,
    );
  });

  test("in its dock over a web tile: the eyes follow the OS pointer across the web page and ignore other apps", async (app) => {
    await app.setViewport(260, 440);
    await app.page.goto(`${app.origin}/companion/dock/?pty=demo&test=1`, {
      waitUntil: "load",
    });
    const sel = `[data-testid=companion-dock] ${OVERLAY}`;
    await waitFor(() => app.exists(sel), 5000, "the dock's companion");

    // Install a desktop pointer stub before showing the dock so OS polling starts with it.
    await app.eval(() => {
      const g = globalThis as unknown as {
        __e2eDock: { show(s: Record<string, unknown>): void; hide(): void };
        __e2ePointerState: {
          x: number;
          y: number;
          window: string | null;
        };
        __e2ePointer: {
          capabilities(): Promise<{ pointer: boolean }>;
          getPointer(): Promise<
            { x: number; y: number; buttons: number; window: string | null }
          >;
          getWindowState(): Promise<{
            contentBounds: {
              x: number;
              y: number;
              width: number;
              height: number;
            };
            bounds: { x: number; y: number; width: number; height: number };
            screen: { scaleFactor: number };
          }>;
        };
      };
      g.__e2ePointerState = { x: 1100, y: 700, window: "main" };
      g.__e2ePointer = {
        capabilities: () => Promise.resolve({ pointer: true }),
        getPointer: () =>
          Promise.resolve({ ...g.__e2ePointerState, buttons: 0 }),
        getWindowState: () =>
          Promise.resolve({
            contentBounds: { x: 1000, y: 400, width: 260, height: 440 },
            bounds: { x: 1000, y: 400, width: 260, height: 440 },
            screen: { scaleFactor: 2 },
          }),
      };
      g.__e2eDock.show({
        corner: "bottom-right",
        frame: { width: 260, height: 440 },
      });
    });
    await landed(app);

    const readGaze = () =>
      app.eval((s: string) => {
        const holder = document.querySelector<HTMLElement>(
          `${s} svg.companion-avatar`,
        )?.parentElement;
        if (!holder) return null;
        const n = (k: string) =>
          parseFloat(holder.style.getPropertyValue(`--companion-gaze-${k}`)) ||
          0;
        return { lx: n("lx"), ly: n("ly"), rx: n("rx"), ry: n("ry") };
      }, sel);

    // Move pointer far to the left and above the dock (over the parent web tile in `"main"`).
    await app.eval(() => {
      const g = globalThis as unknown as {
        __e2ePointerState: { x: number; y: number; window: string | null };
      };
      g.__e2ePointerState = { x: 300, y: 120, window: "main" };
    });
    await waitFor(
      async () => {
        const g = await readGaze();
        return g !== null && g.lx < -2 && g.ly < -2;
      },
      2500,
      "dock eyes looking left and up toward web tile pointer",
    );

    // Move pointer to the right and far below the companion inside the workspace window.
    await app.eval(() => {
      const g = globalThis as unknown as {
        __e2ePointerState: { x: number; y: number; window: string | null };
      };
      g.__e2ePointerState = { x: 1500, y: 1500, window: "main" };
    });
    await waitFor(
      async () => {
        const g = await readGaze();
        return g !== null && g.rx > 2 && g.ry > 1;
      },
      2500,
      "dock eyes looking right and down",
    );

    // Pointer leaves Qutty onto another app (`window: null`): eyes drift back to neutral.
    await app.eval(() => {
      const g = globalThis as unknown as {
        __e2ePointerState: { x: number; y: number; window: string | null };
      };
      g.__e2ePointerState = { x: 50, y: 50, window: null };
    });
    await waitFor(
      async () => {
        const g = await readGaze();
        return g !== null && Math.abs(g.lx) < 0.1 && Math.abs(g.ly) < 0.1 &&
          Math.abs(g.rx) < 0.1 && Math.abs(g.ry) < 0.1;
      },
      3500,
      "dock eyes drifted back to neutral when pointer left app",
    );
  });

  test("web-tile dock glass card matches inline glass card size and horizontal trim", async (app) => {
    // Measure inline glass card in the workspace with Puppy look.
    await pickLook(app, "puppy");
    await waitFor(
      () => app.exists(`${OVERLAY} [data-testid=companion-glass][data-placed]`),
      3000,
      "inline Puppy glass card placed",
    );
    await landed(app);
    // Wait until inline glass card leftPad stabilizes after look switch & placement.
    let prevLeftPad = NaN;
    await waitFor(
      async () => {
        const lp = await app.eval((o: string) => {
          const g = document.querySelector<HTMLElement>(
            `${o} [data-testid=companion-glass]`,
          );
          const svg = document.querySelector<SVGSVGElement>(
            `${o} svg.companion-avatar`,
          );
          const bead = document.querySelector<SVGGElement>(
            `${o} .companion-puppy`,
          );
          if (!g || !svg || !bead) return NaN;
          const sr = svg.getBoundingClientRect();
          const vb = svg.viewBox.baseVal;
          const bb = bead.getBBox();
          const beadLeft = sr.left + ((bb.x - vb.x) / vb.width) * sr.width;
          return beadLeft - g.getBoundingClientRect().left;
        }, OVERLAY);
        const settled = Number.isFinite(lp) && Number.isFinite(prevLeftPad) &&
          Math.abs(lp - prevLeftPad) < 0.25;
        prevLeftPad = lp;
        return settled;
      },
      3000,
      "inline Puppy glass card settled",
    );
    const inline = await app.eval((o: string) => {
      const g = document.querySelector<HTMLElement>(
        `${o} [data-testid=companion-glass]`,
      )!;
      const svg = document.querySelector<SVGSVGElement>(
        `${o} svg.companion-avatar`,
      )!;
      const bead = document.querySelector<SVGGElement>(
        `${o} .companion-puppy`,
      )!;
      const gr = g.getBoundingClientRect();
      const sr = svg.getBoundingClientRect();
      const vb = svg.viewBox.baseVal;
      const bb = bead.getBBox();
      const beadLeft = sr.left + ((bb.x - vb.x) / vb.width) * sr.width;
      return {
        width: gr.width,
        height: gr.height,
        leftPad: beadLeft - gr.left,
      };
    }, OVERLAY);

    // Measure the web-tile dock's glass card with the same Puppy look.
    await app.setViewport(320, 480);
    await app.page.goto(`${app.origin}/companion/dock/?pty=demo&test=1`, {
      waitUntil: "load",
    });
    const sel = `[data-testid=companion-dock] ${OVERLAY}`;
    await waitFor(() => app.exists(sel), 5000, "the dock's companion");
    await waitFor(
      async () => {
        await app.eval(() => {
          (globalThis as unknown as {
            __e2eDock: { show(s: Record<string, unknown>): void };
          }).__e2eDock.show({
            corner: "bottom-right",
            frame: { width: 260, height: 440 },
          });
        });
        return (await app.attr(
          "[data-testid=companion-dock]",
          "data-dock-hidden",
        )) === null;
      },
      5000,
      "the dock shown",
    );
    await waitFor(
      () =>
        app.exists(
          "[data-testid=companion-dock] [data-testid=companion-glass][data-placed]",
        ),
      3000,
      "dock Puppy glass card placed",
    );
    await landed(app);
    const dock = await app.eval(() => {
      const root = document.querySelector<HTMLElement>(
        "[data-testid=companion-dock]",
      )!;
      const g = root.querySelector<HTMLElement>(
        "[data-testid=companion-glass]",
      )!;
      const svg = root.querySelector<SVGSVGElement>("svg.companion-avatar")!;
      const bead = root.querySelector<SVGGElement>(".companion-puppy")!;
      const gr = g.getBoundingClientRect();
      const sr = svg.getBoundingClientRect();
      const vb = svg.viewBox.baseVal;
      const bb = bead.getBBox();
      const beadLeft = sr.left + ((bb.x - vb.x) / vb.width) * sr.width;
      return {
        width: gr.width,
        height: gr.height,
        leftPad: beadLeft - gr.left,
        dx: parseFloat(root.style.getPropertyValue("--dock-dx")) || 0,
        bleed: parseFloat(root.style.getPropertyValue("--dock-bleed")) || 0,
      };
    });

    assert(
      Math.abs(dock.width - inline.width) <= 1,
      `dock width ${dock.width} should match inline width ${inline.width}`,
    );
    assert(
      Math.abs(dock.height - inline.height) <= 1,
      `dock height ${dock.height} should match inline height ${inline.height}`,
    );
    assert(
      Math.abs(dock.leftPad - inline.leftPad) <= 2.5,
      `dock leftPad ${dock.leftPad} should match inline leftPad ${inline.leftPad}`,
    );
    assert(
      dock.dx > 0,
      `dock should trim unused left overlay space via --dock-dx (got ${dock.dx})`,
    );
    assertEquals(
      dock.bleed,
      10,
      "dock should bleed DOCK_FIT_PAD vertically to match inline card placement",
    );
  });
});
