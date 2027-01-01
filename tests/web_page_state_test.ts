import { assert, assertEquals } from "@std/assert";
import {
  buildRestorePageStateScript,
  CAPTURE_PAGE_STATE_SCRIPT,
  loadPagePreview,
  loadSavedPageState,
  normalizePageStateKey,
  PAGE_PREVIEW_STORAGE_KEY,
  PAGE_STATE_STORAGE_KEY,
  parseCapturedPageState,
  savePagePreview,
  savePageState,
} from "../lib/web/page-state.ts";
import type { SyncStorage } from "../lib/web/synced.ts";

function memoryStorage(maxChars?: number): SyncStorage {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (maxChars !== undefined && value.length > maxChars) {
        throw new DOMException("QuotaExceededError");
      }
      map.set(key, value);
    },
  };
}

Deno.test("normalizePageStateKey strips #hash and rejects non-http(s) or local URLs", () => {
  assertEquals(
    normalizePageStateKey("https://www.youtube.com/watch?v=abc123#comments"),
    "https://www.youtube.com/watch?v=abc123",
  );
  assertEquals(
    normalizePageStateKey("  http://localhost:3000/video?id=7#t  "),
    "http://localhost:3000/video?id=7",
  );
  assertEquals(normalizePageStateKey(""), null);
  assertEquals(normalizePageStateKey("about:blank"), null);
  assertEquals(normalizePageStateKey("app://start"), null);
  assertEquals(normalizePageStateKey("file:///tmp/test.html"), null);
});

Deno.test("savePageState and loadSavedPageState persist mediaTime, paused state, and scrollY with thresholds & LRU", () => {
  const storage = memoryStorage();
  const url = "https://www.youtube.com/watch?v=abc123";

  // Too-early playback (<2s) and tiny scroll (<16px) are not worth saving.
  assertEquals(
    savePageState(url, { mediaTime: 1.2, duration: 300, scrollY: 4 }, storage),
    null,
  );
  assertEquals(loadSavedPageState(url, storage), null);

  // Mid-video paused timestamp + scroll offset persists cleanly (rounded to 0.1s).
  const saved = savePageState(
    url,
    { mediaTime: 142.37, duration: 600, paused: true, scrollY: 320.4 },
    storage,
    1000,
  );
  assertEquals(saved, {
    url,
    mediaTime: 142.4,
    paused: true,
    scrollY: 320,
    savedAt: 1000,
  });
  assertEquals(loadSavedPageState(`${url}#chapter-2`, storage), saved);

  // Finished video (within 3s of duration) drops mediaTime while keeping scrollY.
  const finished = savePageState(
    url,
    { mediaTime: 598.5, duration: 600, paused: true, scrollY: 480 },
    storage,
    2000,
  );
  assertEquals(finished, {
    url,
    scrollY: 480,
    savedAt: 2000,
  });

  // LRU caps at 80 entries, keeping the most recent.
  for (let i = 0; i < 90; i++) {
    savePageState(
      `https://example.com/v/${i}`,
      { mediaTime: 10 + i, paused: true },
      storage,
      3000 + i,
    );
  }
  const rawList = JSON.parse(storage.getItem(PAGE_STATE_STORAGE_KEY) ?? "[]");
  assertEquals(rawList.length, 80);
  assertEquals(
    loadSavedPageState("https://example.com/v/89", storage)?.mediaTime,
    99,
  );
  assertEquals(loadSavedPageState("https://example.com/v/0", storage), null);
});

Deno.test("savePagePreview and loadPagePreview validate image data URLs, size cap, and LRU", () => {
  const storage = memoryStorage();
  const validJpeg = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";

  assertEquals(
    savePagePreview("https://example.com/a", "http://evil", storage),
    false,
  );
  assertEquals(
    savePagePreview(
      "https://example.com/a",
      "data:image/svg+xml;base64,PHN2Zz4=",
      storage,
    ),
    false,
  );
  assertEquals(
    savePagePreview(
      "https://example.com/a",
      `data:image/jpeg;base64,${"A".repeat(160_000)}`,
      storage,
    ),
    false,
  );

  for (let i = 0; i < 9; i++) {
    assertEquals(
      savePagePreview(
        `https://example.com/p/${i}`,
        validJpeg,
        storage,
        100 + i,
      ),
      true,
    );
  }
  const rawList = JSON.parse(storage.getItem(PAGE_PREVIEW_STORAGE_KEY) ?? "[]");
  assertEquals(rawList.length, 6);
  assertEquals(
    loadPagePreview("https://example.com/p/8#hash", storage),
    validJpeg,
  );
  assertEquals(loadPagePreview("https://example.com/p/0", storage), null);
});

Deno.test("savePageState gracefully trims oldest entries when storage quota is tight", () => {
  const storage = memoryStorage(260);
  savePageState("https://example.com/1", { mediaTime: 15 }, storage, 1);
  savePageState("https://example.com/2", { mediaTime: 25 }, storage, 2);
  savePageState("https://example.com/3", { mediaTime: 35 }, storage, 3);
  savePageState("https://example.com/4", { mediaTime: 45 }, storage, 4);
  assertEquals(
    loadSavedPageState("https://example.com/4", storage)?.mediaTime,
    45,
  );
});

Deno.test("CAPTURE_PAGE_STATE_SCRIPT and parseCapturedPageState extract primary video timestamp and scroll", () => {
  const video = {
    tagName: "VIDEO",
    currentTime: 215.7,
    duration: 900,
    readyState: 4,
    paused: true,
    ended: false,
  };
  const fakeDoc = {
    querySelectorAll: () => [video],
    documentElement: { scrollTop: 180 },
  };
  const fakeWin = { scrollY: 180 };
  const fn = new Function(
    "document",
    "window",
    `return ${CAPTURE_PAGE_STATE_SCRIPT};`,
  );
  const raw = fn(fakeDoc, fakeWin);
  assertEquals(parseCapturedPageState(raw), {
    mediaTime: 215.7,
    duration: 900,
    paused: true,
    scrollY: 180,
  });
  assertEquals(parseCapturedPageState(null), null);
  assertEquals(parseCapturedPageState({}), null);
});

Deno.test("buildRestorePageStateScript seeks video to saved mediaTime, keeps paused, and restores scrollY", () => {
  assertEquals(buildRestorePageStateScript({}), "false");
  assertEquals(
    buildRestorePageStateScript({ mediaTime: 0.5, scrollY: 5 }),
    "false",
  );

  const script = buildRestorePageStateScript({
    mediaTime: 312.5,
    scrollY: 420,
    keepPaused: true,
  });
  assert(script.includes("312.5"));
  assert(script.includes("420"));

  let pauseCalls = 0;
  const video = {
    tagName: "VIDEO",
    currentSrc: "blob:https://example.com/1",
    currentTime: 0,
    duration: 1200,
    readyState: 3,
    paused: false,
    pause() {
      pauseCalls++;
      this.paused = true;
    },
  };
  let scrolledTo: [number, number] | null = null;
  const fakeWin = {
    scrollY: 0,
    scrollTo(x: number, y: number) {
      scrolledTo = [x, y];
      this.scrollY = y;
    },
    addEventListener() {},
  };
  const fakeDoc = {
    readyState: "complete",
    documentElement: { scrollHeight: 2000 },
    querySelectorAll: () => [video],
    addEventListener() {},
    removeEventListener() {},
  };
  const fn = new Function(
    "document",
    "window",
    `return ${script};`,
  );
  const ok = fn(fakeDoc, fakeWin);
  assertEquals(ok, true);
  assertEquals(video.currentTime, 312.5);
  assertEquals(pauseCalls, 1);
  assertEquals(video.paused, true);
  assertEquals(scrolledTo, [0, 420]);
});
