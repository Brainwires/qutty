// What the backend tells the user about downloads outside the Download Manager: the app icon's
// aggregate progress (lib/web/download-notify.ts `aggregateProgress`) and its gate on a runtime
// that has a progress call, the "Download finished / failed" notifications (the decision and the
// text), the shared notifier both notifications use (desktop/notifier.ts), and the backend
// service's glue on fakes (desktop/downloads.ts `DownloadService`).

import { assert, assertEquals } from "@std/assert";
import type { DownloadEntry } from "../lib/web/download-history.ts";
import { DownloadHistory } from "../lib/web/download-history.ts";
import type { WebDownload } from "../lib/web/downloads.ts";
import {
  aggregateProgress,
  DOWNLOAD_TAG_PREFIX,
  downloadNotice,
  ERROR_FLASH_MS,
  noticeClick,
  noticeKind,
  progressSetter,
  sameProgress,
  shouldNotify,
} from "../lib/web/download-notify.ts";
import { SystemNotifier } from "../desktop/notifier.ts";
import { DownloadService } from "../desktop/downloads.ts";

const entry = (patch: Partial<DownloadEntry> = {}): DownloadEntry => ({
  key: "k1",
  url: "https://www.example.com/files/report.pdf",
  filename: "report.pdf",
  receivedBytes: 0,
  state: "progressing",
  paused: false,
  canResume: false,
  startedAt: 0,
  window: "w",
  tile: "t",
  ...patch,
});

// --- the app icon's progress -------------------------------------------------------------------

Deno.test("progress: none running clears it", () => {
  assertEquals(aggregateProgress([], { now: 0 }), null);
  assertEquals(
    aggregateProgress([entry({ state: "completed", receivedBytes: 5 })], {
      now: 0,
    }),
    null,
  );
});

Deno.test("progress: the bytes received over the bytes expected, across downloads", () => {
  const p = aggregateProgress([
    entry({ key: "a", receivedBytes: 25, totalBytes: 100 }),
    entry({ key: "b", receivedBytes: 75, totalBytes: 100 }),
    // Finished and failed ones do not count.
    entry({ key: "c", state: "completed", receivedBytes: 1, totalBytes: 1 }),
    entry({ key: "d", state: "cancelled", receivedBytes: 0, totalBytes: 9 }),
  ], { now: 0 });
  assertEquals(p, { value: 0.5, mode: "normal" });
});

Deno.test("progress: indeterminate while any size is unknown; paused when all are", () => {
  assertEquals(
    aggregateProgress([
      entry({ key: "a", receivedBytes: 25, totalBytes: 100 }),
      entry({ key: "b", receivedBytes: 5 }),
    ], { now: 0 }),
    { value: null, mode: "indeterminate" },
  );
  assertEquals(
    aggregateProgress([
      entry({ key: "a", receivedBytes: 20, totalBytes: 100, paused: true }),
      entry({ key: "b", receivedBytes: 20, totalBytes: 100, paused: true }),
    ], { now: 0 }),
    { value: 0.2, mode: "paused" },
  );
  // One still moving: not paused.
  assertEquals(
    aggregateProgress([
      entry({ key: "a", receivedBytes: 20, totalBytes: 100, paused: true }),
      entry({ key: "b", receivedBytes: 20, totalBytes: 100 }),
    ], { now: 0 })?.mode,
    "normal",
  );
});

Deno.test("progress: a short error after a failure, then back", () => {
  const running = [entry({ receivedBytes: 10, totalBytes: 40 })];
  assertEquals(
    aggregateProgress(running, { now: 1000, failedAt: 900 }),
    { value: 0.25, mode: "error" },
  );
  assertEquals(
    aggregateProgress([], { now: 1000, failedAt: 900 }),
    { value: 1, mode: "error" },
    "the failed one was the last: the error still shows",
  );
  const later = 900 + ERROR_FLASH_MS;
  assertEquals(aggregateProgress([], { now: later, failedAt: 900 }), null);
  assertEquals(
    aggregateProgress(running, { now: later, failedAt: 900 })?.mode,
    "normal",
  );
  assert(sameProgress(null, null));
  assert(
    sameProgress({ value: 0.5, mode: "normal" }, {
      value: 0.5,
      mode: "normal",
    }),
  );
  assertEquals(sameProgress({ value: 0.5, mode: "normal" }, null), false);
});

Deno.test("progress: the runtime's call is used only where it exists and says progress", async () => {
  // Denext 4.22: no setProgress at all.
  assertEquals(await progressSetter({}, () => ({ progress: true })), null);
  assertEquals(await progressSetter(null, () => ({ progress: true })), null);
  const calls: unknown[] = [];
  const mod = {
    setProgress: (value: number | null, opts?: unknown) =>
      void calls.push([value, opts]),
  };
  // The call exists but the runtime does not say it works.
  assertEquals(await progressSetter(mod, () => ({ badge: true })), null);
  assertEquals(
    await progressSetter(mod, () => Promise.reject(new Error("no"))),
    null,
  );
  const set = await progressSetter(mod, () => ({ progress: true }));
  assert(set);
  await set(0.4, { mode: "normal" });
  await set(null);
  assertEquals(calls, [[0.4, { mode: "normal" }], [null, undefined]]);
});

// --- the notifications -------------------------------------------------------------------------

Deno.test("notify: finished and failed are worth one, a cancel or a repeat is not", () => {
  const run = entry();
  assertEquals(noticeKind(run, entry({ state: "completed" })), "finished");
  assertEquals(noticeKind(run, entry({ state: "interrupted" })), "failed");
  assertEquals(noticeKind(run, entry({ state: "cancelled" })), null);
  assertEquals(
    noticeKind(entry({ state: "completed" }), entry({ state: "completed" })),
    null,
  );
  assertEquals(
    noticeKind(undefined, entry({ state: "completed" })),
    "finished",
  );
  assertEquals(shouldNotify({ enabled: true, active: false }), true);
  assertEquals(shouldNotify({ enabled: true, active: true }), false);
  assertEquals(shouldNotify({ enabled: false, active: false }), false);
});

Deno.test("notify: the text and the tag", () => {
  const done = downloadNotice(entry({ state: "completed" }), "finished");
  assertEquals(done, {
    title: "Download finished: report.pdf",
    body: "From example.com",
    tag: `${DOWNLOAD_TAG_PREFIX}k1`,
    data: { download: "k1", kind: "finished" },
  });
  const failed = downloadNotice(
    entry({ state: "interrupted", reason: "network", filename: "big.zip" }),
    "failed",
  );
  assertEquals(failed.title, "Download failed: big.zip — network error");
  assertEquals(failed.body, "Click to open the Download Manager");
  assertEquals(
    downloadNotice(entry({ state: "interrupted" }), "failed").title,
    "Download failed: report.pdf — it stopped",
  );
  const long = downloadNotice(
    entry({ filename: `${"x".repeat(100)}.zip` }),
    "finished",
  );
  assert(long.title.length < 90, "a long name is cut short");
  assert(long.title.endsWith("…"));
  assertEquals(noticeClick({ tag: "qutty-wait-pty-1", data: null }), null);
  assertEquals(noticeClick({ tag: DOWNLOAD_TAG_PREFIX, data: null }), null);
  assertEquals(
    noticeClick({ tag: done.tag, data: done.data }),
    { key: "k1", kind: "finished" },
  );
  assertEquals(
    noticeClick({ tag: done.tag, data: null }),
    { key: "k1", kind: "failed" },
    "data lost: the manager, the safe guess",
  );
});

// --- the shared notifier -----------------------------------------------------------------------

Deno.test("shared notifier: frontmost from any window, clicks routed by tag, a refusal is undefined", async () => {
  const n = new SystemNotifier();
  assertEquals(await n.post({ title: "x" }), undefined, "not installed");
  n.windowActive("a", false);
  n.windowActive("b", true);
  assert(n.active);
  n.windowClosed("b");
  assertEquals(n.active, false);
  const got: string[] = [];
  n.onClick("qutty-wait-", (c) => got.push(`wait:${c.tag}`));
  n.onClick(DOWNLOAD_TAG_PREFIX, (c) => got.push(`dl:${c.tag}`));
  assert(n.clicked({ tag: "qutty-wait-1", data: null }));
  assert(n.clicked({ tag: `${DOWNLOAD_TAG_PREFIX}k`, data: null }));
  assertEquals(n.clicked({ tag: "other", data: null }), false);
  assertEquals(got, ["wait:qutty-wait-1", `dl:${DOWNLOAD_TAG_PREFIX}k`]);
  n.install(() => Promise.reject(new Error("denied")));
  assertEquals(await n.post({ title: "x" }), undefined);
  n.install(() => Promise.resolve({ close() {} }));
  assert(await n.post({ title: "x" }));
});

// --- the backend service, on fakes -------------------------------------------------------------

const step = (patch: Partial<WebDownload> = {}): WebDownload => ({
  id: 1,
  url: "https://example.com/a.zip",
  filename: "a.zip",
  receivedBytes: 0,
  state: "progressing",
  paused: false,
  canResume: false,
  path: "/d/a.zip",
  ...patch,
});

function service(opts: { active?: boolean } = {}) {
  const history = new DownloadHistory({
    read: () => Promise.resolve(null),
    write: () => {},
    exists: () => Promise.resolve(true),
    now: () => 0,
  });
  const notifier = new SystemNotifier();
  const posted: { title: string; tag?: string }[] = [];
  notifier.install((o) => {
    posted.push(o);
    return Promise.resolve({ close() {} });
  });
  notifier.windowActive("w1", opts.active === true);
  const emitted: [string, unknown, string | undefined][] = [];
  const opened: [string, string][] = [];
  const activated: (string | undefined)[] = [];
  const progress: unknown[] = [];
  let windowOpen = true;
  const s = new DownloadService({
    history,
    notifier,
    emit: (event, data, window) => void emitted.push([event, data, window]),
    open: (kind, path) => {
      opened.push([kind, path]);
      return Promise.resolve();
    },
    activate: (window) => {
      activated.push(window);
      return windowOpen ? window ?? "w1" : undefined;
    },
    setProgress: (value, o) => void progress.push([value, o?.mode]),
    now: () => 0,
    setTimeout: () => 0,
  });
  return {
    s,
    notifier,
    posted,
    emitted,
    opened,
    activated,
    progress,
    closeWindows: () => void (windowOpen = false),
  };
}

Deno.test("service: notifies only while Qutty is in the background, and only if on", async () => {
  const front = service({ active: true });
  front.s.report("w1", "web-1", step());
  front.s.report("w1", "web-1", step({ state: "completed" }));
  await Promise.resolve();
  assertEquals(front.posted, [], "the user is in Qutty");

  const away = service();
  away.s.report("w1", "web-1", step());
  away.s.report("w1", "web-1", step({ state: "completed" }));
  away.s.report("w1", "web-1", step({ id: 2 }));
  away.s.report(
    "w1",
    "web-1",
    step({ id: 2, state: "interrupted", reason: "network" }),
  );
  await Promise.resolve();
  assertEquals(away.posted.map((p) => p.title), [
    "Download finished: a.zip",
    "Download failed: a.zip — network error",
  ]);

  const off = service();
  off.s.setNotify(false);
  off.s.report("w1", "web-1", step());
  off.s.report("w1", "web-1", step({ state: "completed" }));
  await Promise.resolve();
  assertEquals(off.posted, []);
});

Deno.test("service: every change goes to every window; control goes to the download's window", async () => {
  const { s, emitted, progress } = service();
  s.report("w2", "web-3", step({ id: 9, totalBytes: 10, receivedBytes: 5 }));
  const changed = emitted.filter(([e]) => e === "changed");
  assertEquals(changed.length, 1);
  assertEquals(changed[0][2], undefined, "broadcast");
  assertEquals(progress, [[0.5, "normal"]], "the icon's progress");
  const key = (await s.list()).entries[0].key;
  await s.act(key, "pause");
  assertEquals(emitted.at(-1), [
    "control",
    { tile: "web-3", id: 9, action: "pause" },
    "w2",
  ]);
  // Over: nothing to control, and the progress is cleared.
  s.report("w2", "web-3", step({ id: 9, state: "cancelled" }));
  assertEquals(progress.at(-1), [null, undefined]);
  let refused = false;
  await s.act(key, "cancel").catch(() => (refused = true));
  assert(refused);
  await s.act(key, "remove");
  assertEquals(emitted.at(-1), ["changed", { remove: [key] }, undefined]);
});

Deno.test("service: a click on finished shows the file; on failed opens the manager", async () => {
  const t = service();
  t.s.report("w1", "web-1", step());
  t.s.report("w1", "web-1", step({ state: "completed" }));
  const done = (await t.s.list()).entries[0];
  t.notifier.clicked({
    tag: `${DOWNLOAD_TAG_PREFIX}${done.key}`,
    data: { download: done.key, kind: "finished" },
  });
  await Promise.resolve();
  assertEquals(t.opened, [["reveal", "/d/a.zip"]]);
  assertEquals(t.activated.length, 1, "Qutty comes forward");

  t.s.report("w1", "web-1", step({ id: 2 }));
  t.s.report("w1", "web-1", step({ id: 2, state: "interrupted" }));
  const failed = (await t.s.list()).entries[1];
  t.notifier.clicked({
    tag: `${DOWNLOAD_TAG_PREFIX}${failed.key}`,
    data: { download: failed.key, kind: "failed" },
  });
  assertEquals(t.emitted.at(-1), ["openManager", {}, "w1"]);

  // No window to show it in: the next window's first list opens it.
  t.closeWindows();
  t.notifier.clicked({
    tag: `${DOWNLOAD_TAG_PREFIX}${failed.key}`,
    data: null,
  });
  assertEquals((await t.s.list()).openManager, true);
  assertEquals((await t.s.list()).openManager, false, "once");
});

Deno.test("service: a closed window's downloads end", async () => {
  const { s } = service();
  s.report("w1", "web-1", step());
  s.windowClosed("w1");
  assertEquals((await s.list()).entries.map((e) => e.state), ["cancelled"]);
});
