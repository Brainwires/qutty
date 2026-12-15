import { assert, assertEquals } from "@std/assert";
import {
  DEFAULT_CRASH_GUARD_CONFIG,
  listWebTabProcesses,
  onWebTabProcesses,
  registerWebTabProcess,
  TabCrashGuard,
  unregisterWebTabProcess,
} from "../lib/web/crash-guard.ts";

Deno.test("TabCrashGuard: auto-restarts with exponential backoff and trips crash-loop breaker after maxAutoRestarts", () => {
  const guard = new TabCrashGuard({
    windowMs: 60_000,
    maxAutoRestarts: 3,
    baseBackoffMs: 400,
    maxBackoffMs: 5_000,
  });

  const t0 = 1_000_000;
  const d1 = guard.recordTermination(
    { reason: "crash", exitCode: 11 },
    "https://example.com/",
    t0,
  );
  assertEquals(d1, {
    action: "auto-restart",
    attempt: 1,
    maxAttempts: 3,
    delayMs: 400,
    recentCrashes: 1,
  });

  const d2 = guard.recordTermination(
    { reason: "memory" },
    "https://example.com/",
    t0 + 2_000,
  );
  assertEquals(d2, {
    action: "auto-restart",
    attempt: 2,
    maxAttempts: 3,
    delayMs: 1000,
    recentCrashes: 2,
  });

  const d3 = guard.recordTermination(
    { reason: "crash", exitCode: 6 },
    "https://example.com/",
    t0 + 5_000,
  );
  assertEquals(d3, {
    action: "auto-restart",
    attempt: 3,
    maxAttempts: 3,
    delayMs: 2500,
    recentCrashes: 3,
  });

  // 4th crash within 60s window trips the crash-loop circuit breaker!
  const d4 = guard.recordTermination(
    { reason: "crash", exitCode: 11 },
    "https://example.com/",
    t0 + 10_000,
  );
  assertEquals(d4.action, "halt-crash-loop");
  if (d4.action === "halt-crash-loop") {
    assertEquals(d4.recentCrashes, 4);
    assertEquals(d4.windowMs, 60_000);
    assertEquals(d4.history.length, 4);
    assertEquals(d4.history[3].autoRestarted, false);
  }

  const snap = guard.snapshot(t0 + 10_000);
  assertEquals(snap.health, "crash-loop");
  assertEquals(snap.loopTripped, true);
  assertEquals(snap.totalCrashes, 4);
  assertEquals(snap.autoRestarts, 3);
});

Deno.test("TabCrashGuard: expires old crashes outside sliding window, resets on markHealthy and manual reload", () => {
  const guard = new TabCrashGuard({
    windowMs: 60_000,
    maxAutoRestarts: 2,
    baseBackoffMs: 400,
    maxBackoffMs: 5_000,
  });

  const t0 = 100_000;
  assertEquals(
    guard.recordTermination({ reason: "crash" }, "https://a.test/", t0).action,
    "auto-restart",
  );
  assertEquals(
    guard.recordTermination({ reason: "crash" }, "https://a.test/", t0 + 1000)
      .action,
    "auto-restart",
  );
  // Outside the 60s window -> auto-restarts again cleanly from attempt 1!
  const afterWindow = guard.recordTermination(
    { reason: "crash" },
    "https://a.test/",
    t0 + 70_000,
  );
  assertEquals(afterWindow.action, "auto-restart");
  if (afterWindow.action === "auto-restart") {
    assertEquals(afterWindow.attempt, 1);
  }

  // Healthy uptime resets the consecutive budget
  guard.markHealthy();
  assertEquals(guard.snapshot(t0 + 100_000).health, "running");
  assertEquals(guard.snapshot(t0 + 100_000).recentCrashes, 0);

  // Manual kill from Task Manager halts cleanly without surprise auto-restart
  const manual = guard.recordTermination(
    { reason: "killed" },
    "https://a.test/",
    t0 + 101_000,
    { manualKill: true },
  );
  assertEquals(manual.action, "halt-manual");
  assertEquals(guard.snapshot(t0 + 101_000).health, "stopped");

  // Manual reload resets stopped / crash-loop state
  guard.resetForManualReload();
  assertEquals(guard.snapshot(t0 + 102_000).health, "running");
  assertEquals(DEFAULT_CRASH_GUARD_CONFIG.maxAutoRestarts, 3);
});

Deno.test("WebTabProcess registry: tracks per-tab isolated processes and notifies Task Manager listeners", () => {
  let notifications = 0;
  const off = onWebTabProcesses(() => {
    notifications++;
  });
  try {
    registerWebTabProcess({
      tileId: "t-proc-1",
      title: "Docs",
      url: "https://example.com/",
      isolated: true,
      processInfo: { pid: 5510, memoryBytes: 42_000_000 },
      health: "running",
      totalCrashes: 0,
      autoRestarts: 0,
      loopTripped: false,
      restart: () => {},
      terminate: () => {},
      refreshInfo: () => {},
    });
    const list = listWebTabProcesses();
    const entry = list.find((p) => p.tileId === "t-proc-1");
    assert(entry);
    assertEquals(entry.processInfo?.pid, 5510);
    assertEquals(entry.isolated, true);
    assert(notifications >= 1);

    unregisterWebTabProcess("t-proc-1");
    assertEquals(
      listWebTabProcesses().some((p) => p.tileId === "t-proc-1"),
      false,
    );
  } finally {
    off();
    unregisterWebTabProcess("t-proc-1");
  }
});
