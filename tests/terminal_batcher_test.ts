import { assertEquals } from "@std/assert";
import { AdaptiveWriteBatcher } from "../lib/terminal-batcher.ts";

Deno.test("AdaptiveWriteBatcher passes interactive small chunks through immediately with 0ms latency", () => {
  const out: string[] = [];
  const batcher = new AdaptiveWriteBatcher((s) => out.push(s), {
    flushDelayMs: 50,
    interactiveThreshold: 512,
  });
  batcher.write("a");
  batcher.write("b");
  batcher.write("c");
  assertEquals(out, ["a", "b", "c"]);
  assertEquals(batcher.bufferedChars, 0);
  batcher.dispose();
});

Deno.test("AdaptiveWriteBatcher coalesces high-throughput burst chunks and flushes immediately at watermark", () => {
  const out: string[] = [];
  const batcher = new AdaptiveWriteBatcher((s) => out.push(s), {
    maxBatchChars: 1000,
    flushDelayMs: 50,
    interactiveThreshold: 128,
  });

  // First large chunk starts a coalesced batch rather than thrashing
  batcher.write("x".repeat(400));
  assertEquals(out.length, 0);
  assertEquals(batcher.bufferedChars, 400);

  // Second chunk stays coalesced
  batcher.write("y".repeat(400));
  assertEquals(out.length, 0);
  assertEquals(batcher.bufferedChars, 800);

  // Crossing watermark flushes all 3 merged in a single write
  batcher.write("z".repeat(250));
  assertEquals(out.length, 1);
  assertEquals(out[0].length, 1050);
  assertEquals(batcher.bufferedChars, 0);

  // Explicit flush drains trailing data cleanly
  batcher.write("tail");
  batcher.flush();
  assertEquals(out.length, 2);
  assertEquals(out[1], "tail");
  batcher.dispose();
});

Deno.test("AdaptiveWriteBatcher flushes via timer and cancels cleanly on dispose", async () => {
  const out: string[] = [];
  const batcher = new AdaptiveWriteBatcher((s) => out.push(s), {
    flushDelayMs: 15,
    interactiveThreshold: 10,
  });

  batcher.write("hello world burst 1");
  batcher.write(" + burst 2");
  assertEquals(out.length, 0);

  await new Promise((r) => setTimeout(r, 40));
  assertEquals(out, ["hello world burst 1 + burst 2"]);

  batcher.write("discarded after dispose");
  batcher.dispose();
  await new Promise((r) => setTimeout(r, 30));
  assertEquals(out.length, 1);
});
