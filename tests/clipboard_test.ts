import { assertEquals } from "@std/assert";
import {
  type ClipboardBackend,
  readClipboardText,
  writeClipboardText,
} from "../lib/clipboard.ts";

Deno.test("writeClipboardText uses native desktop clipboard first (works without WebView user gesture)", async () => {
  const calls: string[] = [];
  const backend: ClipboardBackend = {
    writeNative: (t) => {
      calls.push(`native:${t}`);
      return Promise.resolve();
    },
    readNative: () => Promise.resolve(""),
    writeNavigator: (t) => {
      calls.push(`nav:${t}`);
      return Promise.resolve();
    },
  };
  assertEquals(await writeClipboardText("hello gemini", backend), true);
  assertEquals(calls, ["native:hello gemini"]);
});

Deno.test("writeClipboardText falls back to navigator.clipboard when native bridge fails", async () => {
  const calls: string[] = [];
  const backend: ClipboardBackend = {
    writeNative: () => Promise.reject(new Error("no desktop bridge")),
    readNative: () => Promise.reject(new Error("no desktop bridge")),
    writeNavigator: (t) => {
      calls.push(`nav:${t}`);
      return Promise.resolve();
    },
  };
  assertEquals(await writeClipboardText("fallback text", backend), true);
  assertEquals(calls, ["nav:fallback text"]);

  const bothFail: ClipboardBackend = {
    writeNative: () => Promise.reject(new Error("denied")),
    readNative: () => Promise.reject(new Error("denied")),
    writeNavigator: () => Promise.reject(new Error("NotAllowedError")),
  };
  assertEquals(await writeClipboardText("nope", bothFail), false);
});

Deno.test("readClipboardText uses native desktop clipboard first and falls back to navigator.clipboard", async () => {
  const nativeOk: ClipboardBackend = {
    writeNative: () => Promise.resolve(),
    readNative: () => Promise.resolve("from pasteboard"),
    readNavigator: () => Promise.resolve("from nav"),
  };
  assertEquals(await readClipboardText(nativeOk), "from pasteboard");

  const fallbackOk: ClipboardBackend = {
    writeNative: () => Promise.resolve(),
    readNative: () => Promise.reject(new Error("no desktop bridge")),
    readNavigator: () => Promise.resolve("from nav"),
  };
  assertEquals(await readClipboardText(fallbackOk), "from nav");

  const bothFail: ClipboardBackend = {
    writeNative: () => Promise.resolve(),
    readNative: () => Promise.reject(new Error("denied")),
    readNavigator: () => Promise.reject(new Error("NotAllowedError")),
  };
  assertEquals(await readClipboardText(bothFail), null);
});
