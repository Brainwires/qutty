import { assertEquals } from "@std/assert";
import {
  filterPaletteCommands,
  type PaletteCommand,
  scorePaletteCommand,
} from "../lib/workspace/palette.ts";

const noop = () => {};

const COMMANDS: PaletteCommand[] = [
  { id: "new-term", title: "New Terminal", category: "Tiles", run: noop },
  {
    id: "prev-prompt",
    title: "Jump to Previous Prompt",
    category: "Terminal",
    keywords: "osc 133 shell scroll",
    run: noop,
  },
  {
    id: "copy-out",
    title: "Copy Last Command Output",
    category: "Terminal",
    keywords: "osc 133 clipboard",
    run: noop,
  },
  {
    id: "theme-tokyo",
    title: "Theme: Tokyo Night",
    category: "Theme",
    hint: "dark",
    run: noop,
  },
  {
    id: "settings-pass",
    title: "Settings: Passwords & passkeys",
    category: "Settings",
    keywords: "autofill addresses",
    run: noop,
  },
];

Deno.test("palette: empty query returns commands in natural order", () => {
  assertEquals(
    filterPaletteCommands(COMMANDS, "").map((c) => c.id),
    COMMANDS.map((c) => c.id),
  );
});

Deno.test("palette: ranks title prefix above word-boundary above keyword above fuzzy", () => {
  const sPrefix = scorePaletteCommand(COMMANDS[0], "new");
  const sBoundary = scorePaletteCommand(COMMANDS[1], "prompt");
  const sKeyword = scorePaletteCommand(COMMANDS[1], "osc");
  const sFuzzy = scorePaletteCommand(COMMANDS[0], "ntm");
  assertEquals(sPrefix > sBoundary, true);
  assertEquals(sBoundary > sKeyword, true);
  assertEquals(sKeyword > sFuzzy, true);
  assertEquals(sFuzzy > 0, true);
  assertEquals(scorePaletteCommand(COMMANDS[0], "zzzz"), -1);
});

Deno.test("palette: multi-word query matches across title, category, keywords, and hint", () => {
  assertEquals(
    filterPaletteCommands(COMMANDS, "terminal prompt").map((c) => c.id),
    ["prev-prompt"],
  );
  assertEquals(
    filterPaletteCommands(COMMANDS, "tokyo dark").map((c) => c.id),
    ["theme-tokyo"],
  );
  assertEquals(
    filterPaletteCommands(COMMANDS, "autofill").map((c) => c.id),
    ["settings-pass"],
  );
});
