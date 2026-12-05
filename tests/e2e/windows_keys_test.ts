// Windows Terminal's keys through the real key path (Chromium's key events, the page's listeners,
// xterm): the page is presented as a Windows one (`windows: true`), so this runs in the macOS
// job too, and for real on the Windows e2e job (docs/windows.md, "Test it on a real PC" items 4
// and 5). The native paste of Ctrl+Shift+V is Chromium's own editing command, which only a
// Windows (or Linux) Chromium runs: that case runs where the OS is not macOS.

import { assert, assertEquals } from "@std/assert";
import { type App, suite, waitFor } from "./harness.ts";
import { pointOf } from "./link_helpers.ts";

const WIN = { windows: true };

/** A key event with Ctrl+Alt held that types `text` (AltGr on a German or French keyboard). */
async function altGr(app: App, code: string, text: string, vk: number) {
  for (const type of ["keyDown", "keyUp"] as const) {
    await app.cdp.Input.dispatchKeyEvent({
      type,
      modifiers: 1 | 2, // Alt | Ctrl: what Windows reports for AltGr
      code,
      key: text,
      windowsVirtualKeyCode: vk,
      ...(type === "keyDown" ? { text, unmodifiedText: text } : {}),
    });
  }
}

/** A double click at a point (xterm selects the word under it). */
async function doubleClick(app: App, x: number, y: number) {
  for (const clickCount of [1, 2]) {
    for (const type of ["mousePressed", "mouseReleased"] as const) {
      await app.cdp.Input.dispatchMouseEvent({
        type,
        x,
        y,
        button: "left",
        buttons: type === "mousePressed" ? 1 : 0,
        clickCount,
      });
    }
  }
}

suite("windows keys", (test) => {
  test(
    "the page takes Windows Terminal's keys: Ctrl+Shift+T / W, Ctrl+Alt+N, Ctrl+Tab",
    async (app) => {
      assertEquals(app.platform, "win");
      // Ctrl+Alt+N is by bar number: the bar in the order the tiles were opened.
      await app.setBarOrder("created");
      await app.closeSettings();
      const a = (await app.focusedId())!;
      // Ctrl+Shift+T: a new tile (the harness spells it for the `win` scheme).
      const b = await app.newTerminal("shortcut");
      assert(b !== a);
      // Ctrl+Alt+1 / Ctrl+Alt+2: by bar number.
      await app.shortcut("Digit1");
      await waitFor(async () => (await app.focusedId()) === a, 2000, "tile 1");
      await app.shortcut("Digit2");
      await waitFor(async () => (await app.focusedId()) === b, 2000, "tile 2");
      // Ctrl+Tab: the last used one.
      await app.shortcut("BracketRight");
      await waitFor(
        async () => (await app.focusedId()) === a,
        2000,
        "Ctrl+Tab",
      );
      // Ctrl+Shift+W closes the focused tile.
      await app.shortcut("KeyW");
      await waitFor(
        async () => (await app.count("[data-testid=chip]")) === 1,
        3000,
        "one tile left",
      );
      assertEquals(await app.focusedId(), b);
    },
    WIN,
  );

  test(
    "plain Ctrl+T / Ctrl+W / Ctrl+C reach the terminal; Ctrl+C interrupts the line",
    async (app) => {
      const a = (await app.focusedId())!;
      await app.typeInTerminal(a, "echo abc");
      await app.waitForText(a, "echo abc");
      const before = await app.promptCount(a);
      await app.focusTerminalInput(a);
      await app.ctrl("KeyT");
      await app.ctrl("KeyW");
      await app.ctrl("KeyC");
      await waitFor(
        async () => (await app.promptCount(a)) > before,
        3000,
        "^C ends the line with a new prompt",
      );
      assert((await app.readTerminalText(a)).includes("echo abc^C"));
      assertEquals(await app.count("[data-testid=chip]"), 1, "no tile opened");
      assertEquals(await app.focusedId(), a);
    },
    WIN,
  );

  test(
    "AltGr (Ctrl+Alt) that types a character goes to the terminal, not to a tile",
    async (app) => {
      await app.setBarOrder("created");
      await app.closeSettings();
      const a = (await app.focusedId())!;
      const b = await app.newTerminal();
      await app.focusTerminalInput(b);
      // AltGr+7 is `{` on a German keyboard: here the key of tile 1 with `{` as what it types.
      await altGr(app, "Digit1", "{", 0x31);
      await app.waitForText(b, "{");
      assertEquals(await app.focusedId(), b, "tile 1 did not take it");
      // The same key typing nothing else is the tile key.
      await altGr(app, "Digit1", "1", 0x31);
      await waitFor(async () => (await app.focusedId()) === a, 2000, "tile 1");
    },
    WIN,
  );

  test(
    "Ctrl+Shift+C copies the selection; Ctrl+Shift+V pastes it once",
    async (app) => {
      const a = (await app.focusedId())!;
      await app.cdp.Browser.grantPermissions({
        origin: app.origin,
        permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
      });
      await app.run(a, "echo copy-me-42");
      // The word on the echoed command line (xterm's double click selects a word; `-` is part of
      // it).
      const pt = await pointOf(app, a, "copy-me-42");
      await doubleClick(app, pt.x, pt.y);
      await app.focusTerminalInput(a);
      await app.shortcut("KeyC", { shift: true });
      await waitFor(
        async () =>
          (await app.eval(() =>
            navigator.clipboard.readText().catch(() => "")
          )) === "copy-me-42",
        3000,
        "the selection on the clipboard",
      );
      assert(
        !(await app.lastLine(a)).includes("\x03"),
        "Ctrl+Shift+C is not ^C",
      );
      if (Deno.build.os === "darwin") return; // Chromium's native paste key is not macOS's.
      await app.shortcut("KeyV", { shift: true });
      await waitFor(
        async () => /copy-me-42\s*$/.test(await app.lastLine(a)),
        3000,
        "the paste at the prompt",
      );
      await app.settle();
      const line = await app.lastLine(a);
      assertEquals(line.split("copy-me-42").length, 2, `pasted once: ${line}`);
      assert(line.startsWith("demo:"), line);
    },
    WIN,
  );
});
