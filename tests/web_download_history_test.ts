// The app-wide download history (lib/web/download-history.ts): one entry per download across
// windows and tiles, a download refused at the save panel dropped, bounded at MAX_HISTORY,
// persisted (a running one comes back cancelled), deleted files detected through a fake fs, a
// closed window's downloads ended, and what each row says and offers.

import { assert, assertEquals } from "@std/assert";
import {
  applyChange,
  type DownloadEntry,
  DownloadHistory,
  type DownloadHistoryIo,
  etaSeconds,
  formatEta,
  hasFinished,
  MAX_HISTORY,
  rowActions,
  rowState,
  rowStatus,
  sanitizeEntry,
  sanitizeWebDownload,
  searchDownloads,
  sourceHost,
} from "../lib/web/download-history.ts";
import type { WebDownload } from "../lib/web/downloads.ts";

/** A history on a fake file, clock and fs. */
function fake(opts: { stored?: string | null; missing?: Set<string> } = {}) {
  let clock = 1_000_000;
  const writes: string[] = [];
  const missing = opts.missing ?? new Set<string>();
  const io: DownloadHistoryIo = {
    read: () => Promise.resolve(opts.stored ?? null),
    write: (text) => void writes.push(text),
    exists: (path) => Promise.resolve(!missing.has(path)),
    now: () => clock,
  };
  const history = new DownloadHistory(io);
  return {
    history,
    writes,
    missing,
    tick: (ms: number) => void (clock += ms),
    last: () => JSON.parse(writes.at(-1) ?? "null"),
  };
}

const step = (patch: Partial<WebDownload> = {}): WebDownload => ({
  id: 1,
  url: "https://www.example.com/files/a.zip",
  filename: "a.zip",
  receivedBytes: 0,
  state: "requested",
  paused: false,
  canResume: false,
  ...patch,
});

const W = { window: "win-1", tile: "web-1" };

Deno.test("history: one entry per download, following its steps; a new key per download", () => {
  const { history } = fake();
  const first = history.report(W, step()).entry!;
  assertEquals(first.state, "requested");
  const next = history.report(
    W,
    step({
      state: "progressing",
      receivedBytes: 10,
      totalBytes: 100,
      path: "/d/a.zip",
    }),
  ).entry!;
  assertEquals(next.key, first.key, "the same download");
  assertEquals(history.list().length, 1);
  // The same runtime id from another window (or tile) is another download.
  history.report({ window: "win-2", tile: "web-1" }, step());
  history.report({ window: "win-1", tile: "web-2" }, step());
  assertEquals(history.list().length, 3);
  const done = history.report(
    W,
    step({
      state: "completed",
      receivedBytes: 100,
      totalBytes: 100,
      path: "/d/a.zip",
    }),
  );
  assertEquals(done.ended, "completed");
  assertEquals(done.previous?.state, "progressing");
  assertEquals(done.entry!.window, undefined, "over: no longer tied to a tile");
  // The runtime reusing the id after it ended starts a new entry.
  const again = history.report(W, step()).entry!;
  assert(again.key !== first.key);
});

Deno.test("history: one refused at the save panel is dropped", () => {
  const { history } = fake();
  const e = history.report(W, step()).entry!;
  const r = history.report(W, step({ state: "cancelled" }));
  assertEquals(r.dropped, e.key);
  assertEquals(history.list(), []);
  assertEquals(history.report(W, step({ state: "cancelled" })), {});
  // Cancelled once started: kept as cancelled.
  history.report(W, step({ id: 2, state: "progressing", path: "/d/b" }));
  history.report(W, step({ id: 2, state: "cancelled", path: "/d/b" }));
  assertEquals(history.list().map((x) => x.state), ["cancelled"]);
});

Deno.test("history: bounded at MAX_HISTORY, the oldest finished go, a running one stays", () => {
  const { history, last } = fake();
  history.report(W, step({ id: 0, state: "progressing", path: "/0" }));
  for (let i = 1; i <= MAX_HISTORY + 5; i++) {
    history.report(W, step({ id: i, state: "progressing", path: `/${i}` }));
    history.report(W, step({ id: i, state: "completed", path: `/${i}` }));
  }
  const list = history.list();
  assertEquals(list.length, MAX_HISTORY);
  assertEquals(list[0].runtimeId, 0, "the running one stays");
  assertEquals(list.at(-1)!.path, `/${MAX_HISTORY + 5}`);
  assertEquals(last().entries.length, MAX_HISTORY, "the file is bounded too");
});

Deno.test("history: persisted on changes of state, not on each progress tick", () => {
  const { history, writes, last, tick } = fake();
  history.report(W, step({ state: "progressing", totalBytes: 100 }));
  const n = writes.length;
  tick(500);
  history.report(
    W,
    step({ state: "progressing", receivedBytes: 40, totalBytes: 100 }),
  );
  assertEquals(writes.length, n, "bytes alone are not written");
  history.report(
    W,
    step({ state: "progressing", receivedBytes: 40, paused: true }),
  );
  assertEquals(writes.length, n + 1, "pausing is");
  const stored = last().entries[0];
  // What holds for this run only is never stored.
  assertEquals(
    [stored.window, stored.tile, stored.speed, stored.runtimeId],
    [undefined, undefined, undefined, undefined],
  );
  assertEquals(stored.paused, true);
});

Deno.test("history: loads what was stored; a running entry comes back cancelled", async () => {
  const stored = JSON.stringify({
    version: 1,
    entries: [
      {
        key: "k1",
        url: "https://x.y/a.pdf",
        filename: "a.pdf",
        receivedBytes: 5,
        totalBytes: 5,
        state: "completed",
        path: "/d/a.pdf",
        paused: false,
        canResume: false,
        startedAt: 10,
        endedAt: 20,
      },
      {
        key: "k2",
        url: "https://x.y/b.iso",
        filename: "b.iso",
        receivedBytes: 1,
        state: "progressing",
        paused: true,
        canResume: false,
        startedAt: 30,
      },
      { key: "junk" },
      "nonsense",
      // A duplicate key is dropped.
      {
        key: "k1",
        url: "https://x.y/c",
        filename: "c",
        receivedBytes: 0,
        state: "completed",
        paused: false,
        canResume: false,
        startedAt: 40,
      },
    ],
  });
  const { history, writes } = fake({ stored });
  await history.load();
  const list = history.list();
  assertEquals(list.map((e) => [e.key, e.state]), [
    ["k1", "completed"],
    ["k2", "cancelled"],
  ]);
  assertEquals(list[1].paused, false);
  assert(writes.length > 0, "the cancelled entry is written back");
  // A missing or broken file is an empty history.
  const none = fake({ stored: "{not json" });
  await none.history.load();
  assertEquals(none.history.list(), []);
});

Deno.test("history: a deleted file shows Removed, and back when it returns (fake fs)", async () => {
  const missing = new Set<string>();
  const { history, last } = fake({ missing });
  history.report(W, step({ state: "progressing", path: "/d/a.zip" }));
  history.report(W, step({ state: "completed", path: "/d/a.zip" }));
  assertEquals(await history.checkFiles(), []);
  missing.add("/d/a.zip");
  const changed = await history.checkFiles();
  assertEquals(changed.map((e) => e.removed), [true]);
  assertEquals(rowState(history.list()[0]), "removed");
  assertEquals(rowStatus(history.list()[0]), "Removed");
  assertEquals(last().entries[0].removed, true, "persisted");
  missing.delete("/d/a.zip");
  assertEquals((await history.checkFiles()).map((e) => e.removed), [
    undefined,
  ]);
  assertEquals(rowState(history.list()[0]), "done");
});

Deno.test("history: a closed window's running downloads end cancelled", () => {
  const { history } = fake();
  history.report(W, step({ state: "progressing", path: "/a" }));
  history.report(
    { window: "win-2", tile: "web-9" },
    step({ id: 7, state: "progressing", path: "/b" }),
  );
  const changed = history.windowClosed("win-1");
  assertEquals(changed.map((e) => e.state), ["cancelled"]);
  assertEquals(
    history.list().map((e) => e.state),
    ["cancelled", "progressing"],
  );
  assertEquals(history.windowClosed("win-1"), [], "nothing left there");
});

Deno.test("history: remove and Clear finished leave a running download", () => {
  const { history } = fake();
  const run = history.report(W, step({ state: "progressing", path: "/a" }))
    .entry!;
  history.report(W, step({ id: 2, state: "progressing", path: "/b" }));
  const done = history.report(
    W,
    step({ id: 2, state: "completed", path: "/b" }),
  )
    .entry!;
  history.report(
    W,
    step({ id: 3, state: "interrupted", reason: "network", path: "/c" }),
  );
  assertEquals(history.remove(run.key), false, "a running one stays");
  assertEquals(history.remove(done.key), true);
  assert(hasFinished(history.list()));
  assertEquals(history.clearFinished().length, 1);
  assertEquals(history.list().map((e) => e.key), [run.key]);
  assertEquals(hasFinished(history.list()), false);
  assertEquals(history.clearFinished(), []);
});

Deno.test("history: speed, time left and what a row says", () => {
  const { history, tick } = fake();
  history.report(
    W,
    step({ state: "progressing", totalBytes: 4 * 1024 * 1024, path: "/a" }),
  );
  tick(1000);
  const e = history.report(
    W,
    step({
      state: "progressing",
      receivedBytes: 1024 * 1024,
      totalBytes: 4 * 1024 * 1024,
      path: "/a",
    }),
  ).entry!;
  assertEquals(e.speed, 1024 * 1024);
  assertEquals(etaSeconds(e), 3);
  assertEquals(rowStatus(e), "1.0 MB of 4.0 MB · 1.0 MB/s · 3 s left");
  assertEquals(formatEta(0.2), "1 s left");
  assertEquals(formatEta(150), "3 min left");
  assertEquals(formatEta(7200), "2 h left");
  assertEquals(formatEta(-1), "");
  const paused = history.report(
    W,
    step({
      state: "progressing",
      receivedBytes: 1024 * 1024,
      totalBytes: 4 * 1024 * 1024,
      path: "/a",
      paused: true,
    }),
  ).entry!;
  assertEquals(paused.speed, undefined, "paused: not moving");
  assertEquals(rowState(paused), "paused");
  assertEquals(rowStatus(paused), "Paused, 1.0 MB of 4.0 MB");
  const failed = history.report(
    W,
    step({ state: "interrupted", reason: "server", path: "/a" }),
  ).entry!;
  assertEquals([rowState(failed), rowStatus(failed)], [
    "failed",
    "Failed: server error",
  ]);
});

Deno.test("history: the actions each row offers", () => {
  const { history } = fake();
  const a = (e: DownloadEntry, canPause = true, canRetry = true) =>
    rowActions(e, { canPause, canRetry });
  const running = history.report(W, step({ state: "progressing", path: "/a" }))
    .entry!;
  assertEquals(a(running), {
    open: false,
    reveal: false,
    pause: true,
    resume: false,
    cancel: true,
    retry: false,
    remove: false,
  });
  assertEquals(a(running, false).pause, false, "no Pause where it cannot");
  const done = history.report(W, step({ state: "completed", path: "/a" }))
    .entry!;
  assertEquals(a(done), {
    open: true,
    reveal: true,
    pause: false,
    resume: false,
    cancel: false,
    retry: false,
    remove: true,
  });
  const failed = history.report(
    W,
    step({ id: 4, state: "interrupted", reason: "network" }),
  ).entry!;
  assertEquals([a(failed).retry, a(failed, true, false).retry], [true, false]);
  const resumable = history.report(
    W,
    step({ id: 5, state: "interrupted", canResume: true, path: "/r" }),
  ).entry!;
  assertEquals(
    [a(resumable).resume, a(resumable).cancel, a(resumable).remove],
    [true, true, false],
  );
  // A data: URL has nowhere to download again from.
  const data = history.report(
    W,
    step({ id: 6, url: "data:text/plain,hi", state: "cancelled", path: "/x" }),
  ).entry!;
  assertEquals(a(data).retry, false);
});

Deno.test("history: search, newest first; the source host", () => {
  const { history, tick } = fake();
  history.report(
    W,
    step({ id: 1, filename: "Report.PDF", state: "progressing" }),
  );
  tick(10);
  history.report(
    W,
    step({
      id: 2,
      filename: "b.zip",
      url: "https://cdn.other.org/b.zip",
      state: "progressing",
    }),
  );
  assertEquals(searchDownloads(history.list(), "").map((e) => e.filename), [
    "b.zip",
    "Report.PDF",
  ]);
  assertEquals(
    searchDownloads(history.list(), "report").map((e) => e.filename),
    ["Report.PDF"],
  );
  assertEquals(
    searchDownloads(history.list(), "other.org").map((e) => e.filename),
    ["b.zip"],
  );
  assertEquals(sourceHost("https://www.example.com/x"), "example.com");
  assertEquals(sourceHost("blob:https://x/y"), "");
  assertEquals(sourceHost("not a url"), "");
});

Deno.test("history: untrusted steps and stored entries are checked", () => {
  assertEquals(sanitizeWebDownload(null), null);
  assertEquals(sanitizeWebDownload({ id: 1, state: "weird", url: "x" }), null);
  const d = sanitizeWebDownload({
    id: 3,
    state: "progressing",
    url: "https://x/y",
    filename: "../../etc/passwd",
    receivedBytes: -4,
    totalBytes: "big",
    paused: "yes",
  })!;
  assertEquals(d.filename, "passwd", "never a path");
  assertEquals([d.receivedBytes, d.totalBytes, d.paused], [
    0,
    undefined,
    false,
  ]);
  assertEquals(sanitizeEntry({ key: "k" }), null);
  assertEquals(
    sanitizeEntry({
      key: "k",
      url: "https://x/y",
      filename: "y",
      state: "completed",
      receivedBytes: 1,
      startedAt: 5,
      removed: true,
    })?.removed,
    true,
  );
});

Deno.test("applyChange: upserts keep their place, new ones go last, removals go", () => {
  const e = (key: string, receivedBytes = 0): DownloadEntry => ({
    key,
    url: "https://x/y",
    filename: key,
    receivedBytes,
    state: "progressing",
    paused: false,
    canResume: false,
    startedAt: 0,
  });
  const list = [e("a"), e("b")];
  assertEquals(
    applyChange(list, { upsert: [e("a", 5), e("c")], remove: ["b"] }).map((
      x,
    ) => [x.key, x.receivedBytes]),
    [["a", 5], ["c", 0]],
  );
});

Deno.test("history: a step reported while the file is read is kept, after what was stored", async () => {
  let release: (text: string) => void = () => {};
  const writes: string[] = [];
  const history = new DownloadHistory({
    read: () => new Promise((r) => (release = r)),
    write: (text) => void writes.push(text),
    exists: () => Promise.resolve(true),
    now: () => 50,
  });
  const loading = history.load();
  history.report(W, step({ state: "progressing", path: "/new" }));
  assertEquals(writes, [], "no write over the file being read");
  release(JSON.stringify({
    version: 1,
    entries: [{
      key: "old",
      url: "https://x/y",
      filename: "y",
      state: "completed",
      receivedBytes: 1,
      startedAt: 1,
      paused: false,
      canResume: false,
    }],
  }));
  await loading;
  assertEquals(history.list().map((e) => e.path ?? e.key), ["old", "/new"]);
  assertEquals(JSON.parse(writes.at(-1)!).entries.length, 2, "both saved");
});
