// Demo Updates backend for plain-browser dev & E2E tests.
// Returns `pendingCount: 0` so existing switcher-bar E2E assertions stay completely clean.

import {
  DENEXT_RELEASES_URL,
  FLEET_RELEASES_URL,
  QUTTY_RELEASES_URL,
  type UpdatesSnapshot,
} from "./types.ts";

export interface UpdatesBackend {
  updatesCheck(force?: boolean): Promise<UpdatesSnapshot>;
}

export function createDemoUpdates(): UpdatesBackend {
  return {
    updatesCheck: () =>
      Promise.resolve({
        checkedAt: Date.now(),
        os: "darwin",
        arch: "aarch64",
        qutty: {
          installedVersion: "0.8.44",
          latestVersion: "0.8.44",
          updateAvailable: false,
          releaseUrl: QUTTY_RELEASES_URL,
          viaHomebrew: true,
          hasBrew: true,
        },
        denext: {
          installed: true,
          installedVersion: "4.28.0",
          latestVersion: "4.28.0",
          updateAvailable: false,
          runtime: {
            installed: "3.0.0-denext.44",
            bundled: "3.0.0-denext.44",
            channelAvailable: "3.0.0-denext.44",
            latestPublished: "3.0.0-denext.44",
            revoked: false,
            channelState: "current",
            upgradeAvailable: false,
          },
          releaseUrl: DENEXT_RELEASES_URL,
        },
        fleet: {
          installed: true,
          installedVersion: "0.2.3",
          latestVersion: "0.2.3",
          latestTag: "v0.2.3",
          updateAvailable: false,
          releaseUrl: FLEET_RELEASES_URL,
        },
        pendingCount: 0,
      }),
  };
}
