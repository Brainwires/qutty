// Demo Fleet backend for plain-browser dev & E2E tests.

import type {
  FleetEmbedInfo,
  FleetEventRow,
  FleetMachineRow,
  FleetSnapshotView,
} from "./types.ts";

export interface FleetBackend {
  fleetSnapshot(): Promise<FleetSnapshotView>;
  fleetEvents(limit?: number): Promise<FleetEventRow[]>;
  fleetMachines(): Promise<FleetMachineRow[]>;
  fleetRerunFailed(args: { repo: string; runId: number }): Promise<void>;
  fleetCancelRun(args: { repo: string; runId: number }): Promise<void>;
  fleetOpenApp(): Promise<void>;
  fleetEmbedInfo(): Promise<FleetEmbedInfo>;
  fleetStartBackground(): Promise<void>;
}

export function createDemoFleet(): FleetBackend {
  return {
    fleetSnapshot: () =>
      Promise.resolve({
        available: false,
        stale: true,
        summary: { running: 0, queued: 0, severity: "unknown", reasons: [] },
        pools: [],
        runs: [],
        jobs: [],
        fleetAppInstalled: false,
      }),
    fleetEvents: () => Promise.resolve([]),
    fleetMachines: () => Promise.resolve([]),
    fleetRerunFailed: () => Promise.resolve(),
    fleetCancelRun: () => Promise.resolve(),
    fleetOpenApp: () => Promise.resolve(),
    fleetEmbedInfo: () =>
      Promise.resolve({
        ready: false,
        fleetAppInstalled: false,
        daemonRunning: false,
      }),
    fleetStartBackground: () => Promise.resolve(),
  };
}
