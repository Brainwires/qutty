import { assertEquals } from "@std/assert";
import headless from "@xterm/headless";
import { UnicodeGraphemesAddon } from "../lib/xterm.ts";

const { Terminal } = headless;

Deno.test("terminal graphemes: UnicodeGraphemesAddon registers 15-graphemes and clusters multi-codepoint emoji", async () => {
  const term = new Terminal({ cols: 40, rows: 4, allowProposedApi: true });
  try {
    const addon = new UnicodeGraphemesAddon();
    term.loadAddon(addon);
    assertEquals(term.unicode.versions.includes("15-graphemes"), true);
    term.unicode.activeVersion = "15-graphemes";
    assertEquals(term.unicode.activeVersion, "15-graphemes");

    // Flag (2 regional indicators), skin-tone emoji, and ZWJ family each advance cursor by 2 cells.
    await new Promise<void>((r) => term.write("🇺🇸👋🏽👨‍👩‍👧‍👦X", r));
    const line = term.buffer.active.getLine(0);
    assertEquals(line?.getCell(0)?.getChars(), "🇺🇸");
    assertEquals(line?.getCell(2)?.getChars(), "👋🏽");
    assertEquals(line?.getCell(4)?.getChars(), "👨‍👩‍👧‍👦");
    assertEquals(line?.getCell(6)?.getChars(), "X");
  } finally {
    term.dispose();
  }
});
