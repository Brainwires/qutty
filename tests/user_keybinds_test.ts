// User-defined keybinds and multi-key leader sequences (lib/user-keybinds.ts).

import { assertEquals } from "@std/assert";
import {
  DEFAULT_USER_KEYBINDS,
  formatKeySequence,
  KeySequenceMatcher,
  parseKeySequence,
  sanitizeUserKeybinds,
  unescapeSendText,
  type UserKeybind,
} from "../lib/user-keybinds.ts";

const ev = (
  key: string,
  mods: Partial<
    { ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }
  > = {},
) => ({
  key,
  code: "",
  ctrlKey: mods.ctrlKey ?? false,
  altKey: mods.altKey ?? false,
  shiftKey: mods.shiftKey ?? false,
  metaKey: mods.metaKey ?? false,
});

Deno.test("user keybinds: zero defaults, parses chords and leader sequences per platform", () => {
  assertEquals(DEFAULT_USER_KEYBINDS.length, 0);
  assertEquals(parseKeySequence("Mod+K > Mod+S", "mac"), [
    { key: "k", ctrl: false, alt: false, shift: false, meta: true },
    { key: "s", ctrl: false, alt: false, shift: false, meta: true },
  ]);
  assertEquals(parseKeySequence("Mod+K > Mod+S", "win"), [
    { key: "k", ctrl: true, alt: false, shift: false, meta: false },
    { key: "s", ctrl: true, alt: false, shift: false, meta: false },
  ]);
  assertEquals(parseKeySequence("Ctrl+Space > Up", "mac"), [
    { key: " ", ctrl: true, alt: false, shift: false, meta: false },
    { key: "ArrowUp", ctrl: false, alt: false, shift: false, meta: false },
  ]);
  assertEquals(parseKeySequence("Bogus+Key", "mac"), null);
  assertEquals(formatKeySequence("Ctrl+B > c"), "Ctrl+B › c");
});

Deno.test("KeySequenceMatcher: matches single chords, multi-key leader sequences, Escape cancel, and timeout", () => {
  const binds: UserKeybind[] = [
    { id: "1", sequence: "Alt+Shift+P", action: "command_palette" },
    { id: "2", sequence: "Ctrl+B > c", action: "new_terminal" },
    {
      id: "3",
      sequence: "Ctrl+B > g > s",
      action: "send_text",
      text: "git status\\r",
    },
  ];
  const matcher = new KeySequenceMatcher(binds, "mac", 500);

  // Single chord matches immediately.
  const m1 = matcher.feed(ev("p", { altKey: true, shiftKey: true }), 100);
  assertEquals(m1.kind, "match");
  if (m1.kind === "match") assertEquals(m1.bind.id, "1");

  // Leader sequence: Ctrl+B enters pending, then 'c' matches.
  const p1 = matcher.feed(ev("b", { ctrlKey: true }), 200);
  assertEquals(p1, { kind: "pending", prefix: "Ctrl+B" });
  const m2 = matcher.feed(ev("c"), 300);
  assertEquals(m2.kind, "match");
  if (m2.kind === "match") assertEquals(m2.bind.action, "new_terminal");

  // 3-step sequence.
  assertEquals(matcher.feed(ev("b", { ctrlKey: true }), 1000).kind, "pending");
  assertEquals(matcher.feed(ev("g"), 1100).kind, "pending");
  const m3 = matcher.feed(ev("s"), 1200);
  assertEquals(m3.kind, "match");
  if (m3.kind === "match") assertEquals(m3.bind.id, "3");

  // Escape cancels pending leader cleanly.
  assertEquals(matcher.feed(ev("b", { ctrlKey: true }), 2000).kind, "pending");
  assertEquals(matcher.feed(ev("Escape"), 2100), { kind: "none" });
  assertEquals(matcher.feed(ev("c"), 2200), { kind: "none" });

  // Timeout expires pending leader.
  assertEquals(matcher.feed(ev("b", { ctrlKey: true }), 3000).kind, "pending");
  assertEquals(matcher.feed(ev("c"), 4000), { kind: "none" });
});

Deno.test("unescapeSendText & sanitizeUserKeybinds: decode escapes and drop malformed entries", () => {
  assertEquals(unescapeSendText("\\x1b[A\\r\\n\\t\\\\"), "\x1b[A\r\n\t\\");
  const clean = sanitizeUserKeybinds([
    { id: "ok", sequence: "Ctrl+B > c", action: "new_terminal" },
    { id: "bad-seq", sequence: "NotAMod+x", action: "new_terminal" },
    { id: "bad-act", sequence: "Ctrl+B", action: "nuke_world" },
    {
      id: "send",
      sequence: "Alt+G",
      action: "send_text",
      text: "git status\\r",
    },
  ]);
  assertEquals(clean.length, 2);
  assertEquals(clean[0].id, "ok");
  assertEquals(clean[1].text, "git status\\r");
});
