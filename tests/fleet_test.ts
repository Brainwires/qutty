import { assert, assertEquals } from "@std/assert";
import {
  fleetTitle,
  parseFleetEvents,
  parseFleetMachines,
  parseFleetSnapshot,
  parseFleetStreamState,
  sanitizeFleetTile,
} from "../lib/fleet/types.ts";
import { FleetHostService } from "../desktop/fleet.ts";

Deno.test("parseFleetSnapshot parses Fleet snapshot.json structure accurately", () => {
  const raw = {
    written_at: "2026-12-12T09:40:00.000Z",
    summary: { running: 2, queued: 1, severity: "warn", reasons: ["1 queued"] },
    pools: [
      {
        id: "mac-arm",
        label: "macOS ARM",
        state: "ok",
        reason: "",
        slots: 2,
        busy: 1,
        running: 1,
        queued: 1,
      },
    ],
    runs: [
      {
        repo: "Brainwires/qutty",
        run_id: 48956449683,
        workflow: "CI",
        branch: "train/0.8.42",
        sha: "60d9f4dccb69",
        status: "in_progress",
        conclusion: null,
        html_url:
          "https://github.com/Brainwires/qutty/actions/runs/48956449683",
      },
    ],
    jobs: [
      {
        repo: "Brainwires/qutty",
        run_id: 48956449683,
        job_id: 150575515037,
        name: "End-to-end (Chromium)",
        status: "in_progress",
        pool: "mac-arm",
        runner_name: "mac-arm-01",
      },
    ],
  };
  const snap = parseFleetSnapshot(raw, {
    fleetAppInstalled: true,
    nowMs: Date.parse("2026-12-12T09:40:30.000Z"),
  });
  assertEquals(snap.available, true);
  assertEquals(snap.stale, false);
  assertEquals(snap.summary.running, 2);
  assertEquals(snap.summary.queued, 1);
  assertEquals(snap.summary.severity, "warn");
  assertEquals(snap.pools.length, 1);
  assertEquals(snap.pools[0].id, "mac-arm");
  assertEquals(snap.runs.length, 1);
  assertEquals(snap.runs[0].runId, 48956449683);
  assertEquals(snap.jobs.length, 1);
  assertEquals(snap.fleetAppInstalled, true);
});

Deno.test("parseFleetEvents and parseFleetMachines handle live records and ignore malformed lines", () => {
  const jsonl = [
    JSON.stringify({
      ts: "2026-12-12T09:30:00Z",
      kind: "job_completed",
      severity: "ok",
      repo: "Brainwires/qutty",
      message: "All 18 jobs green",
    }),
    "{not-json",
    JSON.stringify({
      ts: "2026-12-12T09:35:00Z",
      kind: "runner_offline",
      severity: "alert",
      message: "Pool down",
    }),
  ].join("\n");
  const events = parseFleetEvents(jsonl, 10);
  assertEquals(events.length, 2);
  assertEquals(events[0].severity, "bad");
  assertEquals(events[1].repo, "Brainwires/qutty");

  const machines = parseFleetMachines({
    machines: [
      {
        hostname: "mac-studio",
        os: "darwin",
        cpu_pct: 42.5,
        mem_pct: 37.5,
        disk_pct: 45,
        online: true,
      },
    ],
  });
  assertEquals(machines.length, 1);
  assertEquals(machines[0].host, "mac-studio");
  assert(machines[0].online);
});

Deno.test("sanitizeFleetTile & fleetTitle validate tabs and filterRepo", () => {
  assertEquals(sanitizeFleetTile(null), undefined);
  assertEquals(sanitizeFleetTile({ tab: "runs", filterRepo: "  qutty  " }), {
    tab: "runs",
    filterRepo: "qutty",
  });
  assertEquals(fleetTitle({}), "Fleet CI");
  assertEquals(
    fleetTitle({ filterRepo: "Brainwires/qutty" }),
    "Fleet — Brainwires/qutty",
  );
});

Deno.test("parseFleetStreamState validates loopback port and optional pid", () => {
  assertEquals(parseFleetStreamState({ port: 8790, pid: 1234 }), {
    port: 8790,
    pid: 1234,
  });
  assertEquals(parseFleetStreamState({ port: 0 }), null);
  assertEquals(parseFleetStreamState({ port: 70000 }), null);
  assertEquals(parseFleetStreamState({ port: "nope" }), null);
  assertEquals(parseFleetStreamState(null), null);
});

Deno.test("FleetHostService.embedInfo discovers running tile UI and handles older/stopped daemons", async () => {
  const dir = await Deno.makeTempDir({ prefix: "qutty-fleet-embed-" });
  try {
    await Deno.writeTextFile(
      `${dir}/fleet-stream.json`,
      JSON.stringify({ port: 8790, pid: 42 }),
    );
    await Deno.writeTextFile(
      `${dir}/fleet-stream-token`,
      "token_0123456789abcdefghijklmnopqrstuvwxyz\n",
    );

    const runner = {
      run: () => Promise.resolve({ code: 0, out: "" }),
    };

    // Case 1: Live Fleet daemon with `/ui/health` ready
    let seenAuth = "";
    const svcLive = new FleetHostService({
      os: "darwin",
      runner,
      dataDirs: [dir],
      fetch: (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        assertEquals(url, "http://127.0.0.1:8790/ui/health");
        seenAuth = new Headers(init?.headers).get("authorization") ?? "";
        return Promise.resolve(
          new Response(
            JSON.stringify({ ok: true, mode: "tile", version: "0.2.4" }),
            { status: 200 },
          ),
        );
      },
    });
    const live = await svcLive.embedInfo();
    assertEquals(
      seenAuth,
      "Bearer token_0123456789abcdefghijklmnopqrstuvwxyz",
    );
    assertEquals(live.ready, true);
    assertEquals(live.origin, "http://127.0.0.1:8790");
    assertEquals(live.url, "http://127.0.0.1:8790/?mode=tile");
    assertEquals(live.version, "0.2.4");
    assertEquals(live.daemonRunning, true);

    // Case 2: Older Fleet daemon running without `/ui/` (404)
    const svcOlder = new FleetHostService({
      os: "darwin",
      runner,
      dataDirs: [dir],
      fetch: () => Promise.resolve(new Response("not found", { status: 404 })),
    });
    const older = await svcOlder.embedInfo();
    assertEquals(older.ready, false);
    assertEquals(older.daemonRunning, true);

    // Case 3: Daemon stopped (connection refused)
    const svcDown = new FleetHostService({
      os: "darwin",
      runner,
      dataDirs: [dir],
      fetch: () => Promise.reject(new TypeError("Connection refused")),
    });
    const down = await svcDown.embedInfo();
    assertEquals(down.ready, false);
    assertEquals(down.daemonRunning, false);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});
