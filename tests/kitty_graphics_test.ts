// Kitty graphics protocol (APC `ESC _ G ... ESC \`) parsing, chunked transfers, raw RGB/RGBA PNG
// encoding, query replies, delete handling, and iTerm2 OSC 1337 bridge tests.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  encodeRawToPng,
  KittyGraphicsState,
  parseKittyParams,
} from "../lib/kitty-graphics.ts";

// 1x1 transparent PNG in base64.
const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

Deno.test("parseKittyParams: parses action, format, ids, dimensions, chunking, quiet, and delete", () => {
  assertEquals(
    parseKittyParams("a=T,f=100,i=42,c=10,r=5,m=1,q=1"),
    {
      action: "T",
      format: 100,
      id: 42,
      placementId: 0,
      width: 0,
      height: 0,
      cols: 10,
      rows: 5,
      more: true,
      quiet: 1,
      deleteMode: "a",
    },
  );
  assertEquals(parseKittyParams("a=d,d=i,i=7").deleteMode, "i");
});

Deno.test("KittyGraphicsState: answers capability queries (a=q) and honors quiet flags", () => {
  const replies: string[] = [];
  const gfx = new KittyGraphicsState((r) => replies.push(r));

  assertEquals(
    gfx.process("before\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\after"),
    "beforeafter",
  );
  assertEquals(replies, ["\x1b_Gi=31;OK\x1b\\"]);

  // Quiet q=1 suppresses OK replies.
  gfx.process("\x1b_Gi=32,a=q,q=1;\x1b\\");
  assertEquals(replies.length, 1);
});

Deno.test("KittyGraphicsState: handles chunked PNG transmit+display (a=T), split escapes, put (a=p), and delete (a=d)", () => {
  const replies: string[] = [];
  const gfx = new KittyGraphicsState((r) => replies.push(r));
  const half1 = PNG_1X1.slice(0, 40);
  const half2 = PNG_1X1.slice(40);

  // Transmit first chunk (m=1) split across a boundary right at ESC.
  const o1 = gfx.process(`hi\x1b`);
  const o2 = gfx.process(`_Ga=T,f=100,i=5,c=12,r=4,m=1;${half1}\x1b\\`);
  assertEquals(o1 + o2, "hi");
  assertEquals(replies.length, 0);

  // Final chunk (m=0) emits iTerm2 OSC 1337 inline image and sends OK reply.
  const o3 = gfx.process(`\x1b_Gm=0;${half2}\x1b\\done`);
  assertStringIncludes(
    o3,
    `\x1b]1337;File=inline=1;width=12;height=4:${PNG_1X1}\x07`,
  );
  assert(o3.endsWith("done"));
  assertEquals(replies, ["\x1b_Gi=5;OK\x1b\\"]);
  assertEquals(gfx.storedCount, 1);

  // Put (a=p) re-displays cached image by id without resending payload.
  const o4 = gfx.process("\x1b_Ga=p,i=5,c=8,r=3;\x1b\\");
  assertStringIncludes(
    o4,
    `\x1b]1337;File=inline=1;width=8;height=3:${PNG_1X1}\x07`,
  );

  // Delete by id removes cached image; subsequent put returns ENOENT.
  gfx.process("\x1b_Ga=d,d=i,i=5;\x1b\\");
  assertEquals(gfx.storedCount, 0);
  gfx.process("\x1b_Ga=p,i=5;\x1b\\");
  assertStringIncludes(replies.at(-1)!, "ENOENT");
});

Deno.test("encodeRawToPng & KittyGraphicsState: encodes raw f=24 RGB and f=32 RGBA into valid PNG", () => {
  const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]); // 2x1 RGBA
  const png = encodeRawToPng(rgba, 2, 1, 4)!;
  assert(png !== null);
  // PNG magic header: 89 50 4E 47 0D 0A 1A 0A
  assertEquals([...png.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);

  const replies: string[] = [];
  const gfx = new KittyGraphicsState((r) => replies.push(r));
  const b64 = btoa(String.fromCharCode(...rgba));
  const out = gfx.process(`\x1b_Ga=T,f=32,s=2,v=1,i=9;${b64}\x1b\\`);
  assertStringIncludes(out, "\x1b]1337;File=inline=1:");
  assertEquals(replies, ["\x1b_Gi=9;OK\x1b\\"]);
});
