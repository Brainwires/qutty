// Synchronized output (DEC mode 2026) and Kitty keyboard protocol (CSI u) unit tests.

import { assertEquals } from "@std/assert";
import {
  KITTY_FLAG_DISAMBIGUATE,
  KITTY_FLAG_REPORT_ALL_KEYS,
  KITTY_FLAG_REPORT_ALTERNATE,
  KITTY_FLAG_REPORT_EVENTS,
  KITTY_FLAG_REPORT_TEXT,
  KittyKeyboardState,
  SyncOutputBuffer,
} from "../lib/terminal-protocols.ts";

Deno.test("SyncOutputBuffer: passes through outside sync mode and flushes frames atomically at ?2026l", () => {
  const out: string[] = [];
  const sync = new SyncOutputBuffer((c) => out.push(c), { timeoutMs: 500 });

  sync.write("hello ");
  assertEquals(out, ["hello "]);
  assertEquals(sync.active, false);
  assertEquals(sync.decrqmReply(), "\x1b[?2026;2$y");

  // Begin sync frame, feed multiple chunks, end sync frame.
  sync.write("\x1b[?2026hframe-1 ");
  assertEquals(sync.active, true);
  assertEquals(sync.decrqmReply(), "\x1b[?2026;1$y");
  assertEquals(out, ["hello "]);

  sync.write("part-2");
  assertEquals(out, ["hello "]);

  sync.write(" end\x1b[?2026lafter");
  assertEquals(sync.active, false);
  assertEquals(out, ["hello ", "frame-1 part-2 end", "after"]);
  sync.dispose();
});

Deno.test("SyncOutputBuffer: handles split escape sequences across chunks and safety timeout flush", async () => {
  const out: string[] = [];
  const sync = new SyncOutputBuffer((c) => out.push(c), { timeoutMs: 30 });

  sync.write("pre\x1b[?20");
  assertEquals(out, ["pre"]);
  sync.write("26hinside");
  assertEquals(sync.active, true);
  assertEquals(out, ["pre"]);
  sync.write("!\x1b[?202");
  assertEquals(out, ["pre"]);
  sync.write("6l");
  assertEquals(sync.active, false);
  assertEquals(out, ["pre", "inside!"]);

  // Unterminated sync block flushes automatically after safety timeout.
  sync.write("\x1b[?2026hstuck-frame");
  assertEquals(sync.active, true);
  await new Promise((r) => setTimeout(r, 60));
  assertEquals(sync.active, false);
  assertEquals(out, ["pre", "inside!", "stuck-frame"]);
  sync.dispose();
});

Deno.test("KittyKeyboardState: stack push/pop/set/query semantics", () => {
  const k = new KittyKeyboardState();
  assertEquals(k.flags, 0);
  assertEquals(k.active, false);
  assertEquals(k.handleCsi("?", []), "\x1b[?0u");

  k.handleCsi(">", [KITTY_FLAG_DISAMBIGUATE]);
  assertEquals(k.flags, 1);
  assertEquals(k.handleCsi("?", []), "\x1b[?1u");

  // Push a second level, OR flag 2 onto top, then pop back to 1.
  k.handleCsi(">", [KITTY_FLAG_DISAMBIGUATE]);
  k.handleCsi("=", [KITTY_FLAG_REPORT_EVENTS, 2]);
  assertEquals(k.flags, 3);
  k.handleCsi("=", [KITTY_FLAG_DISAMBIGUATE, 3]);
  assertEquals(k.flags, 2);

  k.handleCsi("<", [1]);
  assertEquals(k.flags, 1);
  k.handleCsi("<", [10]);
  assertEquals(k.flags, 0);
});

Deno.test("KittyKeyboardState: encodes disambiguated, modified, event-type, alternate, and text keys", () => {
  const k = new KittyKeyboardState();
  const base = {
    type: "keydown",
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
  };

  // Inactive: everything returns null (xterm default).
  assertEquals(k.encodeKey({ ...base, key: "Escape" }), null);

  // Flag 1 (disambiguate): Escape, Ctrl+i, Shift+Enter, Ctrl+ArrowUp are CSI u / modified.
  k.handleCsi(">", [KITTY_FLAG_DISAMBIGUATE]);
  assertEquals(k.encodeKey({ ...base, key: "Escape" }), "\x1b[27u");
  assertEquals(k.encodeKey({ ...base, key: "Enter" }), null);
  assertEquals(
    k.encodeKey({ ...base, key: "Enter", shiftKey: true }),
    "\x1b[13;2u",
  );
  assertEquals(
    k.encodeKey({ ...base, key: "i", ctrlKey: true }),
    "\x1b[105;5u",
  );
  assertEquals(
    k.encodeKey({ ...base, key: "ArrowUp", ctrlKey: true }),
    "\x1b[1;5A",
  );
  // Plain printable 'a' still passes through to xterm.
  assertEquals(k.encodeKey({ ...base, key: "a" }), null);

  // Flag 1 + 2 (report events): keyup & repeat include :3 / :2.
  k.handleCsi("=", [KITTY_FLAG_DISAMBIGUATE | KITTY_FLAG_REPORT_EVENTS, 1]);
  assertEquals(
    k.encodeKey({ ...base, type: "keyup", key: "a" }),
    "\x1b[97;1:3u",
  );
  assertEquals(
    k.encodeKey({ ...base, key: "Enter", repeat: true }),
    "\x1b[13;1:2u",
  );

  // All flags (disambiguate + alternate + all keys + text): Shift+A reports 97:65;2;65u.
  k.handleCsi("=", [
    KITTY_FLAG_DISAMBIGUATE | KITTY_FLAG_REPORT_ALTERNATE |
    KITTY_FLAG_REPORT_ALL_KEYS | KITTY_FLAG_REPORT_TEXT,
    1,
  ]);
  assertEquals(
    k.encodeKey({ ...base, key: "A", code: "KeyA", shiftKey: true }),
    "\x1b[97:65;2;65u",
  );
  assertEquals(
    k.encodeKey({ ...base, key: "Shift", shiftKey: true }),
    "\x1b[57441;2u",
  );
});
