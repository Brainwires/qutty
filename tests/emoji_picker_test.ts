import { assertEquals, assertExists } from "@std/assert";
import { emojiPickerHint, emojiPickerLabel } from "../lib/os-labels.ts";
import {
  buildWinEmojiInputBuffer,
  showNativeEmojiPicker,
  WIN_INPUT_STRUCT_SIZE,
} from "../desktop/os/emoji-picker.ts";
import {
  buildTextareaEmojiPicker,
  buildTextContextMenuEntries,
} from "../app/text-context-menu.ts";
import {
  PAGE_FIRST_CONTEXT_MENU_INSTALL_SCRIPT,
  parseContextMenuVerdict,
} from "../lib/web/context-menu-shim.ts";

Deno.test("emojiPickerLabel and emojiPickerHint match Chrome per platform", () => {
  assertEquals(emojiPickerLabel("mac"), "Emoji & Symbols");
  assertEquals(emojiPickerHint("mac"), "⌃⌘Space");
  assertEquals(emojiPickerLabel("win"), "Emoji");
  assertEquals(emojiPickerHint("win"), "Win+.");
  assertEquals(emojiPickerLabel("other"), null);
  assertEquals(emojiPickerHint("other"), undefined);
});

Deno.test("buildWinEmojiInputBuffer builds a valid 4-event 64-bit Win32 INPUT array", () => {
  const buf = buildWinEmojiInputBuffer();
  assertEquals(WIN_INPUT_STRUCT_SIZE, 40);
  assertEquals(buf.byteLength, 4 * 40);
  const view = new DataView(buf.buffer);
  const expected = [
    { vk: 0x5b, flags: 0 }, // VK_LWIN down
    { vk: 0xbe, flags: 0 }, // VK_OEM_PERIOD down
    { vk: 0xbe, flags: 0x0002 }, // VK_OEM_PERIOD up
    { vk: 0x5b, flags: 0x0002 }, // VK_LWIN up
  ];
  for (let i = 0; i < expected.length; i++) {
    const base = i * WIN_INPUT_STRUCT_SIZE;
    assertEquals(view.getUint32(base, true), 1); // INPUT_KEYBOARD
    assertEquals(view.getUint16(base + 8, true), expected[i].vk);
    assertEquals(view.getUint16(base + 10, true), 0);
    assertEquals(view.getUint32(base + 12, true), expected[i].flags);
  }
});

Deno.test("showNativeEmojiPicker returns false safely on Linux and in headless tests", () => {
  assertEquals(showNativeEmojiPicker("linux"), false);
  // Headless `deno test` has no NSApplication loaded on macOS; must return false cleanly.
  if (Deno.build.os === "darwin") {
    assertEquals(showNativeEmojiPicker("darwin"), false);
  }
});

Deno.test("buildTextContextMenuEntries places Emoji & Symbols at the top with a separator", () => {
  let opened = 0;
  const noop = () => {};
  const entries = buildTextContextMenuEntries({
    selectedText: "",
    hasText: true,
    emojiPicker: {
      label: "Emoji & Symbols",
      hint: "⌃⌘Space",
      open: () => {
        opened++;
      },
    },
    onCut: noop,
    onCopy: noop,
    onPaste: noop,
    onSelectAll: noop,
    onWritingTool: noop,
    onTransform: noop,
  });

  assertEquals(entries[0].kind, "item");
  if (entries[0].kind === "item") {
    assertEquals(entries[0].id, "edit-emoji-picker");
    assertEquals(entries[0].label, "Emoji & Symbols");
    assertEquals(entries[0].hint, "⌃⌘Space");
    entries[0].run({ newTile: false });
  }
  assertEquals(opened, 1);
  assertEquals(entries[1].kind, "sep");
  assertEquals(entries[2].kind, "item");
  if (entries[2].kind === "item") {
    assertEquals(entries[2].id, "edit-cut");
  }
});

Deno.test("buildTextContextMenuEntries omits Emoji & Symbols when emojiPicker is absent", () => {
  const noop = () => {};
  const entries = buildTextContextMenuEntries({
    selectedText: "",
    hasText: false,
    onCut: noop,
    onCopy: noop,
    onPaste: noop,
    onSelectAll: noop,
    onWritingTool: noop,
    onTransform: noop,
  });
  assertEquals(entries[0].kind, "item");
  if (entries[0].kind === "item") {
    assertEquals(entries[0].id, "edit-cut");
  }
});

Deno.test("buildTextareaEmojiPicker respects platform and backend availability", () => {
  const show = () => Promise.resolve(true);
  assertEquals(
    buildTextareaEmojiPicker({
      getEl: () => null,
      start: 0,
      end: 0,
      showEmojiPicker: null,
      platform: "mac",
    }),
    undefined,
  );
  assertEquals(
    buildTextareaEmojiPicker({
      getEl: () => null,
      start: 0,
      end: 0,
      showEmojiPicker: show,
      platform: "other",
    }),
    undefined,
  );
  const mac = buildTextareaEmojiPicker({
    getEl: () => null,
    start: 0,
    end: 0,
    showEmojiPicker: show,
    platform: "mac",
  });
  assertExists(mac);
  assertEquals(mac.label, "Emoji & Symbols");
  assertEquals(mac.hint, "⌃⌘Space");

  const win = buildTextareaEmojiPicker({
    getEl: () => null,
    start: 0,
    end: 0,
    showEmojiPicker: show,
    platform: "win",
  });
  assertExists(win);
  assertEquals(win.label, "Emoji");
  assertEquals(win.hint, "Win+.");
});

Deno.test("context-menu shim parses isEditable and inspects composedPath for Shadow DOM inputs", () => {
  assertEquals(
    parseContextMenuVerdict({
      installed: true,
      handled: false,
      isEditable: true,
    }),
    { installed: true, handled: false, isEditable: true },
  );
  assertEquals(
    parseContextMenuVerdict({
      installed: true,
      handled: false,
      isEditable: false,
    }),
    { installed: true, handled: false },
  );
  assertEquals(
    PAGE_FIRST_CONTEXT_MENU_INSTALL_SCRIPT.includes("isContentEditable"),
    true,
  );
  assertEquals(
    PAGE_FIRST_CONTEXT_MENU_INSTALL_SCRIPT.includes("composedPath"),
    true,
  );
});
