// The app icon's progress bar from the backend (desktop/app-progress.ts): the runtime's
// `Deno.dock.setProgress` behind its feature checks, the throttle in front of it, and the
// downloads' aggregate (desktop/downloads.ts `DownloadService`) reaching a fake runtime.
//
// Run: deno test -A tests/

import { assertEquals } from "@std/assert";
import {
  PROGRESS_INTERVAL_MS,
  ProgressThrottle,
  runtimeProgress,
} from "../desktop/app-progress.ts";
import { DownloadService } from "../desktop/downloads.ts";
import { SystemNotifier } from "../desktop/notifier.ts";
import { DownloadHistory } from "../lib/web/download-history.ts";
import type { WebDownload } from "../lib/web/downloads.ts";
import {
  type AppProgress,
  ERROR_FLASH_MS,
} from "../lib/web/download-notify.ts";

/** A fake runtime `Deno`: its `Deno.dock.setProgress` calls, `platformFeatures().progress`. */
function fakeRuntime(progress: unknown = "dock") {
  const calls: unknown[][] = [];
  return {
    calls,
    deno: {
      dock: {
        setProgress: (...args: unknown[]) => void calls.push(args),
      },
      desktop: { platformFeatures: () => ({ progress }) },
    },
  };
}

/** A clock and timers the test moves on. */
function fakeTime() {
  let now = 0;
  let timers: { at: number; fn: () => void }[] = [];
  return {
    now: () => now,
    setTimeout: (fn: () => void, ms: number) => {
      timers.push({ at: now + ms, fn });
      return 0;
    },
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = timers.filter((t) => t.at <= until)
          .sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((t) => t !== due);
        now = due.at;
        due.fn();
      }
      now = until;
    },
  };
}

// --- runtimeProgress --------------------------------------------------------------------------

Deno.test("runtimeProgress: only where Deno.dock.setProgress and a place to show it exist", () => {
  assertEquals(runtimeProgress({}), null, "no Deno.dock");
  assertEquals(runtimeProgress(null), null);
  assertEquals(
    runtimeProgress({ dock: {}, desktop: { platformFeatures: () => ({}) } }),
    null,
    "a runtime before 3.0.0-denext.37",
  );
  assertEquals(
    runtimeProgress({ dock: { setProgress() {} }, desktop: {} }),
    null,
    "no platformFeatures",
  );
  assertEquals(
    runtimeProgress(fakeRuntime(null).deno),
    null,
    "Linux without a launcher that shows it",
  );
  assertEquals(
    runtimeProgress({
      dock: { setProgress() {} },
      desktop: {
        platformFeatures: () => {
          throw new Error("no");
        },
      },
    }),
    null,
  );
  for (const where of ["dock", "taskbar", "launcher-entry"]) {
    assertEquals(typeof runtimeProgress(fakeRuntime(where).deno), "function");
  }
});

Deno.test("runtimeProgress: values, modes, and the bar cleared", () => {
  const rt = fakeRuntime("taskbar");
  const set = runtimeProgress(rt.deno)!;
  set(0.25, { mode: "normal" });
  set(null, { mode: "indeterminate" });
  set(null, { mode: "paused" });
  set(1, { mode: "error" });
  set(0.5);
  set(null);
  assertEquals(rt.calls, [
    [0.25, "normal"],
    [0, "indeterminate"],
    [0, "paused"],
    [1, "error"],
    [0.5, "normal"],
    [null],
  ]);
});

// --- ProgressThrottle -------------------------------------------------------------------------

const normal = (value: number): AppProgress => ({ value, mode: "normal" });

Deno.test("throttle: about 4 a second, the newest one last", () => {
  const time = fakeTime();
  const sent: (AppProgress | null)[] = [];
  const t = new ProgressThrottle({
    send: (p) => void sent.push(p),
    now: time.now,
    setTimeout: time.setTimeout,
  });
  t.push(normal(0.1));
  assertEquals(sent, [normal(0.1)], "the first goes at once");
  // 20 updates a second for 2 seconds.
  for (let i = 2; i <= 41; i++) {
    time.advance(50);
    t.push(normal(i / 100));
  }
  time.advance(PROGRESS_INTERVAL_MS);
  // At 0, 250, …, 2000 ms, then the last one (asked for at 2000) at 2250.
  assertEquals(sent.length, 10, "one per 250 ms");
  assertEquals(sent.at(-1), normal(0.41), "the last one asked for goes");
  // Nothing new: nothing more.
  time.advance(1000);
  assertEquals(sent.length, 10);
});

Deno.test("throttle: a burst that ends where it started sends nothing more", () => {
  const time = fakeTime();
  const sent: (AppProgress | null)[] = [];
  const t = new ProgressThrottle({
    send: (p) => void sent.push(p),
    now: time.now,
    setTimeout: time.setTimeout,
  });
  t.push(normal(0.5));
  t.push(normal(0.6));
  t.push(normal(0.5));
  time.advance(1000);
  assertEquals(sent, [normal(0.5)]);
});

Deno.test("throttle: a change of mode or a clear goes at once", () => {
  const time = fakeTime();
  const sent: (AppProgress | null)[] = [];
  const t = new ProgressThrottle({
    send: (p) => void sent.push(p),
    now: time.now,
    setTimeout: time.setTimeout,
  });
  t.push(normal(0.1));
  time.advance(10);
  t.push(normal(0.2));
  t.push({ value: 0.2, mode: "paused" });
  assertEquals(sent.at(-1), { value: 0.2, mode: "paused" });
  t.push(null);
  assertEquals(sent.at(-1), null);
  time.advance(1000);
  assertEquals(sent, [normal(0.1), { value: 0.2, mode: "paused" }, null]);
});

// --- the downloads on a fake runtime ----------------------------------------------------------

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

/** A download service with no window (nothing activates) on a fake runtime's progress bar. */
function service() {
  const time = fakeTime();
  const rt = fakeRuntime("dock");
  const history = new DownloadHistory({
    read: () => Promise.resolve(null),
    write: () => {},
    exists: () => Promise.resolve(true),
    now: time.now,
  });
  const s = new DownloadService({
    history,
    notifier: new SystemNotifier(),
    emit: () => {},
    open: () => Promise.resolve(),
    activate: () => undefined,
    setProgress: runtimeProgress(rt.deno)!,
    now: time.now,
    setTimeout: time.setTimeout,
  });
  return { s, time, calls: rt.calls };
}

Deno.test("downloads → Deno.dock.setProgress: bytes over totals, indeterminate, cleared", () => {
  const { s, time, calls } = service();
  s.report("w1", "web-1", step({ id: 1, totalBytes: 100, receivedBytes: 10 }));
  assertEquals(calls, [[0.1, "normal"]]);
  time.advance(PROGRESS_INTERVAL_MS);
  s.report("w1", "web-2", step({ id: 2, totalBytes: 300, receivedBytes: 90 }));
  assertEquals(calls.at(-1), [0.25, "normal"], "(10 + 90) / (100 + 300)");
  time.advance(PROGRESS_INTERVAL_MS);
  s.report("w1", "web-3", step({ id: 3, receivedBytes: 5 }));
  assertEquals(calls.at(-1), [0, "indeterminate"], "a size is unknown");
  time.advance(PROGRESS_INTERVAL_MS);
  for (const id of [1, 2, 3]) {
    s.report("w1", `web-${id}`, step({ id, state: "completed" }));
  }
  assertEquals(calls.at(-1), [null], "nothing runs: the bar goes");
});

Deno.test("downloads → Deno.dock.setProgress: a failure shows red, briefly", () => {
  const { s, time, calls } = service();
  s.report("w1", "web-1", step({ totalBytes: 100, receivedBytes: 40 }));
  time.advance(100);
  s.report("w1", "web-1", step({ state: "interrupted", reason: "network" }));
  assertEquals(calls.at(-1), [1, "error"]);
  time.advance(ERROR_FLASH_MS + 100);
  assertEquals(calls.at(-1), [null], "then cleared");
});

Deno.test("downloads → Deno.dock.setProgress: throttled while bytes stream in", () => {
  const { s, time, calls } = service();
  // 10 steps a second, for 3 seconds, of a 1000-byte download.
  for (let i = 1; i <= 30; i++) {
    s.report("w1", "web-1", step({ totalBytes: 1000, receivedBytes: i * 30 }));
    time.advance(100);
  }
  time.advance(PROGRESS_INTERVAL_MS);
  // At most one per 250 ms (12 in 3 s, and the first), the last one the newest.
  assertEquals(calls.length <= 13, true, `${calls.length} calls`);
  assertEquals(calls.at(-1), [0.9, "normal"]);
});

Deno.test("downloads: Denext's wrapper, where it shows up, replaces the runtime's call", () => {
  const { s, calls } = service();
  const wrapper: unknown[][] = [];
  s.useHostProgress((value, o) => void wrapper.push([value, o?.mode]));
  s.report("w1", "web-1", step({ totalBytes: 100, receivedBytes: 50 }));
  assertEquals(calls, []);
  assertEquals(wrapper, [[0.5, "normal"]]);
});
