// lib/web/new-window.ts: what a web tile opens for its view's `new-window` (a popup the engine
// did not open, a `target="_blank"` link, a ⌘- or middle-clicked link).

import { assert, assertEquals } from "@std/assert";
import {
  answerNewWindow,
  isUserTab,
  openUrlFromQuery,
  openUrlQuery,
  POPUP_GAP_MS,
} from "../lib/web/new-window.ts";

const T = 1_000_000;

Deno.test("new window: a ⌘- / middle-click opens a background tile, with Shift a focused one", () => {
  assertEquals(
    answerNewWindow(
      { url: "https://example.org/a", disposition: "background-tab" },
      T,
      0,
    ),
    { tile: { url: "https://example.org/a", background: true }, popupAt: 0 },
  );
  assertEquals(
    answerNewWindow(
      { url: "https://example.org/b", disposition: "foreground-tab" },
      T,
      0,
    ).tile,
    { url: "https://example.org/b", background: false },
  );
  assert(isUserTab("background-tab") && isUserTab("foreground-tab"));
  assert(!isUserTab("popup") && !isUserTab("tab"));
});

Deno.test("new window: the user's clicks are never held back; a page's popups one a second", () => {
  // Three ⌘-clicks in the same instant, right after a popup: all open.
  for (let i = 0; i < 3; i++) {
    const a = answerNewWindow(
      { url: `https://example.org/${i}`, disposition: "background-tab" },
      T,
      T,
    );
    assertEquals(a.tile?.background, true);
    assertEquals(a.popupAt, T, "a click does not count as a popup");
  }
  const first = answerNewWindow(
    { url: "https://ads.example/", disposition: "popup" },
    T,
    0,
  );
  assertEquals(first, {
    tile: { url: "https://ads.example/", background: false },
    popupAt: T,
  });
  const again = answerNewWindow(
    { url: "https://ads.example/2", disposition: "tab" },
    T + POPUP_GAP_MS - 1,
    first.popupAt,
  );
  assertEquals(again, { tile: null, popupAt: T });
  assertEquals(
    answerNewWindow(
      { url: "https://ads.example/3", disposition: "tab" },
      T + POPUP_GAP_MS,
      first.popupAt,
    ).tile?.url,
    "https://ads.example/3",
  );
});

Deno.test("new window: only http(s) opens", () => {
  for (
    const url of ["javascript:alert(1)", "file:///etc/passwd", "about:blank"]
  ) {
    assertEquals(
      answerNewWindow({ url, disposition: "foreground-tab" }, T, 0),
      { tile: null, popupAt: 0 },
    );
  }
});

Deno.test("new window: openUrlQuery / openUrlFromQuery round-trips http(s) URLs and rejects unsafe schemes", () => {
  const yt = "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s";
  const q = openUrlQuery(yt);
  assert(q.startsWith("?openUrl="));
  assertEquals(openUrlFromQuery(q), yt);
  assertEquals(openUrlFromQuery(`${q}&profile=work`), yt);
  assertEquals(openUrlFromQuery("?private=ws-12345678&" + q.slice(1)), yt);

  for (
    const bad of [
      "",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "about:blank",
      "app://history",
    ]
  ) {
    assertEquals(openUrlQuery(bad), "");
    assertEquals(
      openUrlFromQuery(`?openUrl=${encodeURIComponent(bad)}`),
      undefined,
    );
  }
  assertEquals(openUrlFromQuery(""), undefined);
});
