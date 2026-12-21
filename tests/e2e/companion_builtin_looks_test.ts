// The built-in looks against the demo backend (lib/companion/looks.ts BUILTIN_LOOKS;
// app/companion/look-bodies.tsx): Settings → Companion → Look lists Cutie, Bubbles and Mooey, each
// with a thumbnail drawn by the look itself; picking one draws the companion on that body
// (`data-look-id` and the body's part), in every mood said with `qutty-hook say --mood`, with no
// page error; the choice is saved and survives a reload. A close-up of each look is photographed
// into tests/e2e/__screenshots__ (gitignored), as the other companion tests do.

import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { type App, ROOT, suite, waitFor } from "./harness.ts";
import { MOODS } from "../../lib/companion/face-machine.ts";
import { CHOICE, pickLook as pick } from "./look_helpers.ts";

const OVERLAY = "[data-testid=companion-overlay]";
const SVG = `${OVERLAY} svg.companion-avatar`;
const SHOT_DIR = join(ROOT, "tests/e2e/__screenshots__");

/** Each built-in look and the part only its body has. */
const LOOKS = [
  ["cutie", "circle.companion-bead"],
  [
    "bubbles",
    "g.companion-bead.companion-bubbles circle.companion-bubble-ball",
  ],
  ["mooey", "g.companion-bead.companion-mooey .companion-mooey-muzzle"],
  ["puppy", "g.companion-bead.companion-puppy .companion-puppy-nose"],
  ["kitten", "g.companion-bead.companion-kitten .companion-kitten-whiskers"],
] as const;

/** The companion as drawn: its look, mood and move, and whether `part` is in it. */
function avatar(app: App, part: string) {
  return app.eval(
    (s: string, p: string) => {
      const svg = document.querySelector<SVGSVGElement>(s);
      if (!svg) return null;
      const bead = svg.querySelector(".companion-bead");
      const r = bead?.getBoundingClientRect();
      return {
        look: svg.getAttribute("data-look-id"),
        mood: svg.getAttribute("data-mood"),
        state: svg.getAttribute("data-state"),
        part: !!svg.querySelector(p),
        beads: svg.querySelectorAll(".companion-bead").length,
        bead: r ? { w: r.width, h: r.height, x: r.x, y: r.y } : null,
      };
    },
    SVG,
    part,
  );
}

/** Close the bubble on screen. */
function closeBubble(app: App) {
  return app.eval(() => {
    document.querySelector<HTMLElement>(
      "[data-testid=companion-bubble-close]",
    )?.click();
  });
}

suite("companion built-in looks", (test) => {
  test("the picker lists Cutie, Bubbles, Mooey, Puppy and Kitten, each drawn by the look itself", async (app) => {
    await app.openSettings("companion");
    await waitFor(
      () => app.exists(`${CHOICE}[data-value="kitten"]`),
      3000,
      "the built-in looks",
    );
    const choices = await app.eval(
      (c: string) =>
        [...document.querySelectorAll<HTMLElement>(c)].map((b) => ({
          id: b.dataset.value,
          name: b.textContent?.trim(),
          checked: b.getAttribute("aria-checked"),
          thumb: b.querySelector(".companion-look-thumb svg.companion-avatar")
            ?.getAttribute("data-look-id") ?? null,
          size: (() => {
            const r = b.querySelector(".companion-look-thumb")
              ?.getBoundingClientRect();
            return r ? [Math.round(r.width), Math.round(r.height)] : null;
          })(),
        })),
      CHOICE,
    );
    assertEquals(
      choices.slice(0, 5).map((c) => [c.id, c.name, c.thumb]),
      [
        ["cutie", "Cutie", "cutie"],
        ["bubbles", "Bubbles", "bubbles"],
        ["mooey", "Mooey", "mooey"],
        ["puppy", "Puppy", "puppy"],
        ["kitten", "Kitten", "kitten"],
      ],
    );
    // Cutie is the default; each thumbnail sits in its 56 px square.
    assertEquals(choices.map((c) => c.checked).slice(0, 5), [
      "true",
      "false",
      "false",
      "false",
      "false",
    ]);
    for (const c of choices.slice(0, 5)) {
      assertEquals(c.size, [56, 56], c.id);
    }
    await app.closeSettings();
    // The thumbnails are not the companion: the overlay still has the one face.
    assertEquals(
      await app.eval(
        (o: string) =>
          document.querySelectorAll(`${o} svg.companion-avatar`).length,
        OVERLAY,
      ),
      1,
    );
  });

  for (const [id, part] of LOOKS) {
    test(`${id}: picked, it draws its body in every mood, and stays after a reload`, async (app) => {
      await pick(app, id);
      const first = await waitFor(
        async () => {
          const a = await avatar(app, part);
          return a?.look === id && a.part ? a : null;
        },
        4000,
        `the ${id} look`,
      );
      assertEquals(first.beads, 1);
      assert(first.bead && first.bead.w > 60 && first.bead.h > 60, id);
      assertEquals((await app.settings()).companion.look, id);

      const shell = (await app.focusedId())!;
      for (const mood of MOODS) {
        await app.run(
          shell,
          `qutty-hook say Mood ${mood} --mood ${mood} --timeout 0`,
        );
        await waitFor(
          async () => {
            const a = await avatar(app, part);
            return a?.mood === mood && a.look === id && a.part;
          },
          4000,
          `${id}: the ${mood} face`,
        );
        await closeBubble(app);
      }

      // A close-up, for the PR.
      const a = (await avatar(app, part))!;
      if (a.bead) {
        await Deno.mkdir(SHOT_DIR, { recursive: true });
        const png = await app.page.screenshot({
          format: "png",
          clip: {
            x: a.bead.x - 40,
            y: a.bead.y - 40,
            width: a.bead.w + 80,
            height: a.bead.h + 80,
            scale: 2,
          },
        });
        await Deno.writeFile(join(SHOT_DIR, `companion-look-${id}.png`), png);
      }

      await app.reload();
      await waitFor(
        async () => {
          const r = await avatar(app, part);
          return r?.look === id && r.part;
        },
        4000,
        `${id} after a reload`,
      );
      assertEquals((await app.settings()).companion.look, id);
    });
  }

  test("minimized tab-bar avatar renders full-color SVG fills, white eyes, and hidden thought dots", async (app) => {
    await pick(app, "puppy");
    await waitFor(
      async () => {
        const a = await avatar(app, "g.companion-bead.companion-puppy");
        return a?.look === "puppy" && a.part;
      },
      4000,
      "puppy active before minimize",
    );
    await app.click("[data-testid=companion-minimize]");
    await waitFor(
      () => app.exists("[data-testid=bar-companion-restore]"),
      3000,
      "minimized tab-bar companion restore button",
    );
    const mini = await app.eval(() => {
      const btn = document.querySelector<HTMLElement>(
        "[data-testid=bar-companion-restore]",
      )!;
      const wrap = btn.querySelector<HTMLElement>(".bar-companion-mini")!;
      const eye = btn.querySelector<SVGElement>(".companion-eye-white")!;
      const head = btn.querySelector<SVGElement>(".companion-puppy-head")!;
      const thought = btn.querySelector<SVGElement>(".companion-thought")!;
      const wrapStyle = getComputedStyle(wrap);
      return {
        position: wrapStyle.position,
        btnWidth: Math.round(btn.getBoundingClientRect().width),
        eyeFill: getComputedStyle(eye).fill,
        headFill: getComputedStyle(head).fill,
        thoughtOpacity: getComputedStyle(thought).opacity,
      };
    });
    assertEquals(mini.position, "relative");
    assert(
      mini.btnWidth >= 24 && mini.btnWidth <= 40,
      `restore button should stay square/compact, got ${mini.btnWidth}`,
    );
    assertEquals(mini.eyeFill, "rgb(255, 255, 255)");
    assert(
      mini.headFill.includes("url(") &&
        mini.headFill.includes("companion-puppy-head"),
      `puppy head should use gradient fill, got ${mini.headFill}`,
    );
    assertEquals(mini.thoughtOpacity, "0");
  });
});
