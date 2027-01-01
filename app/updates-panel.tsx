// Settings → General → Updates & Brainwires Tools panel.
// Manages version checks, installs, and upgrades for Qutty, Denext (CLI + independent Runtime),
// and Fleet inside transparent Qutty terminal tiles.

import { useEffect, useState } from "denext";
import {
  buildUpdateActionPlan,
  resolveHeldDenextRuntime,
  type UpdateActionKind,
  type UpdatesSnapshot,
} from "../lib/updates/types.ts";
import { type AppUpdaterView, formatUpdateBadge } from "./use-app-updater.ts";

export interface UpdatesPanelProps {
  snapshot: UpdatesSnapshot | null;
  checking: boolean;
  appUpdater?: AppUpdaterView;
  onCheck(force: boolean): void;
  onRunAction(kind: UpdateActionKind): void;
  onOpenUrl(url: string): void;
}

export function UpdatesPanel(props: UpdatesPanelProps) {
  const { snapshot, checking, appUpdater } = props;
  const [requested, setRequested] = useState(false);

  useEffect(() => {
    if (!snapshot && !checking && !requested) {
      setRequested(true);
      props.onCheck(false);
    }
  }, [snapshot, checking, requested]);

  const canRun = (kind: UpdateActionKind) =>
    snapshot ? buildUpdateActionPlan(kind, snapshot) !== null : false;
  const isChecking = checking || Boolean(appUpdater?.checking);
  const signedUpdate = appUpdater?.available ?? null;
  const quttyHasUpdate = Boolean(
    appUpdater?.restartRequired || signedUpdate ||
      snapshot?.qutty.updateAvailable,
  );
  const progress = appUpdater?.progress ?? null;
  const progressPct = typeof progress?.percent === "number"
    ? Math.max(0, Math.min(100, Math.round(progress.percent)))
    : null;

  return (
    <div class="updates-panel" data-testid="updates-panel">
      <div class="updates-head">
        <span class="field-hint">
          {snapshot
            ? `Last checked ${
              new Date(snapshot.checkedAt).toLocaleTimeString()
            }`
            : checking
            ? "Checking Qutty, Denext & Fleet versions…"
            : "Check for updates to Qutty, Denext (CLI & Runtime), and Fleet."}
        </span>
        <button
          type="button"
          class="btn-quiet"
          data-testid="updates-check-btn"
          disabled={isChecking || Boolean(appUpdater?.busy)}
          onClick={() => {
            props.onCheck(true);
            void appUpdater?.check(true);
          }}
        >
          {isChecking ? "Checking…" : "Check for Updates"}
        </button>
      </div>

      {snapshot?.note && <div class="updates-note">{snapshot.note}</div>}

      {snapshot && (
        <div class="updates-grid">
          {/* Qutty */}
          <div class="updates-card" data-testid="updates-card-qutty">
            <div class="updates-card-top">
              <strong>Qutty</strong>
              <span
                class={`updates-badge ${
                  quttyHasUpdate ? "is-update" : "is-ok"
                }`}
              >
                {appUpdater?.restartRequired
                  ? "Restart to finish update"
                  : signedUpdate
                  ? `${signedUpdate.target === "ui" ? "OTA" : "Update"}: ${
                    formatUpdateBadge(signedUpdate)
                  }`
                  : snapshot.qutty.updateAvailable
                  ? `Update: v${snapshot.qutty.latestVersion}`
                  : "Up to date"}
              </span>
            </div>
            <div class="updates-meta">
              Installed: <code>v{snapshot.qutty.installedVersion}</code>
              {snapshot.qutty.latestVersion && (
                <>
                  {" · "}Latest: <code>v{snapshot.qutty.latestVersion}</code>
                </>
              )}
            </div>
            {signedUpdate && (
              <div class="updates-subrow" data-testid="updates-signed-info">
                <span>
                  <strong>
                    {signedUpdate.target === "ui"
                      ? "Fast UI Over-the-Air Update"
                      : "Signed In-App Update"}
                  </strong>
                  {" · "}
                  <code>{formatUpdateBadge(signedUpdate)}</code>
                </span>
                <span class="field-hint">
                  {signedUpdate.target === "ui"
                    ? "Verified P-256 UI overlay — installs in seconds without redownloading the app."
                    : "Verified P-256 & notarized build — downloads, verifies, swaps in place, and relaunches."}
                </span>
                {signedUpdate.notes && (
                  <p class="updates-notes">{signedUpdate.notes}</p>
                )}
              </div>
            )}
            {appUpdater?.busy && progress && (
              <div class="updates-progress" data-testid="updates-progress">
                <div class="updates-progress-label">
                  <span>
                    {progress.stage === "downloading"
                      ? "Downloading & verifying…"
                      : progress.stage === "applying"
                      ? "Installing & preparing relaunch…"
                      : progress.stage === "ready"
                      ? "Verified — applying…"
                      : "Checking signed feed…"}
                  </span>
                  {progressPct !== null && <span>{progressPct}%</span>}
                </div>
                <div class="updates-progress-track">
                  <div
                    class="updates-progress-fill"
                    style={{
                      width: `${
                        progressPct ??
                          (progress.stage === "applying" ? 100 : 25)
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}
            {appUpdater?.error && (
              <div class="updates-error" data-testid="updates-error">
                {appUpdater.error}
              </div>
            )}
            <div class="updates-actions">
              {appUpdater?.restartRequired && (
                <button
                  type="button"
                  class="btn-primary"
                  data-testid="updates-restart-qutty"
                  onClick={() => appUpdater.restart()}
                >
                  Restart to Apply Update
                </button>
              )}
              {!appUpdater?.restartRequired && signedUpdate && (
                <button
                  type="button"
                  class="btn-primary"
                  data-testid="updates-apply-signed"
                  disabled={appUpdater?.busy}
                  onClick={() => void appUpdater?.install()}
                >
                  {appUpdater?.busy
                    ? "Updating…"
                    : signedUpdate.target === "ui"
                    ? "Update & Restart"
                    : "Update & Relaunch"}
                </button>
              )}
              {!signedUpdate && !appUpdater?.restartRequired &&
                snapshot.qutty.updateAvailable && canRun("upgrade-qutty") && (
                <button
                  type="button"
                  class="btn-primary"
                  data-testid="updates-upgrade-qutty"
                  onClick={() => props.onRunAction("upgrade-qutty")}
                >
                  Upgrade Qutty
                </button>
              )}
              <button
                type="button"
                class="btn-quiet"
                onClick={() => props.onOpenUrl(snapshot.qutty.releaseUrl)}
              >
                Releases
              </button>
            </div>
          </div>

          {/* Denext CLI + independent Denext Runtime */}
          {(() => {
            const heldRuntime = resolveHeldDenextRuntime(
              snapshot.denext.runtime,
            );
            return (
              <div class="updates-card" data-testid="updates-card-denext">
                <div class="updates-card-top">
                  <strong>Denext</strong>
                  <span
                    class={`updates-badge ${
                      !snapshot.denext.installed
                        ? "is-missing"
                        : snapshot.denext.runtime.revoked
                        ? "is-alert"
                        : snapshot.denext.updateAvailable ||
                            snapshot.denext.runtime.upgradeAvailable ||
                            heldRuntime
                        ? "is-update"
                        : "is-ok"
                    }`}
                  >
                    {!snapshot.denext.installed
                      ? "Not installed"
                      : snapshot.denext.runtime.revoked
                      ? "Runtime revoked!"
                      : snapshot.denext.updateAvailable
                      ? `CLI v${snapshot.denext.latestVersion}`
                      : snapshot.denext.runtime.upgradeAvailable
                      ? "Runtime update"
                      : heldRuntime
                      ? "New runtime (opt-in)"
                      : "Up to date"}
                  </span>
                </div>

                <div class="updates-meta">
                  {snapshot.denext.installed
                    ? (
                      <>
                        CLI:{" "}
                        <code>
                          v{snapshot.denext.installedVersion ?? "installed"}
                        </code>
                        {snapshot.denext.latestVersion && (
                          <>
                            {" / "}Latest:{" "}
                            <code>v{snapshot.denext.latestVersion}</code>
                          </>
                        )}
                      </>
                    )
                    : (
                      <>
                        Write-once Deno framework
                        {snapshot.denext.latestVersion
                          ? ` (latest v${snapshot.denext.latestVersion})`
                          : ""}
                      </>
                    )}
                </div>

                <div
                  class="updates-subrow"
                  data-testid="updates-denext-runtime"
                >
                  <span>
                    <strong>Runtime:</strong>{" "}
                    <code>
                      {snapshot.denext.runtime.installed ??
                        snapshot.denext.runtime.latestPublished ?? "—"}
                    </code>
                    {snapshot.denext.runtime.channelAvailable &&
                      snapshot.denext.runtime.channelAvailable !==
                        snapshot.denext.runtime.installed &&
                      (
                        <>
                          {" → "}
                          <code>
                            {snapshot.denext.runtime.channelAvailable}
                          </code>
                        </>
                      )}
                    {heldRuntime && (
                      <>
                        {" → "}
                        <code>{heldRuntime}</code>{" "}
                        <span class="field-hint">(new, 24h hold)</span>
                      </>
                    )}
                  </span>
                  <span class="field-hint">
                    {heldRuntime
                      ? "Newly published on the signed channel (inside the 24-hour age hold). Opt in now or wait for automatic upgrade."
                      : "Upgrades independently via signed channel without a full Denext CLI release."}
                  </span>
                </div>

                <div class="updates-actions">
                  {!snapshot.denext.installed
                    ? (
                      <button
                        type="button"
                        class="btn-primary"
                        data-testid="updates-install-denext"
                        onClick={() => props.onRunAction("install-denext")}
                      >
                        Install Denext
                      </button>
                    )
                    : (
                      <>
                        {snapshot.denext.runtime.upgradeAvailable && (
                          <button
                            type="button"
                            class="btn-primary"
                            data-testid="updates-upgrade-denext-runtime"
                            onClick={() =>
                              props.onRunAction("upgrade-denext-runtime")}
                          >
                            Upgrade Runtime
                          </button>
                        )}
                        {heldRuntime && (
                          <button
                            type="button"
                            class={snapshot.denext.runtime.upgradeAvailable
                              ? "btn-quiet"
                              : "btn-primary"}
                            data-testid="updates-use-held-denext-runtime"
                            title={`Run denext runtime use ${heldRuntime}`}
                            onClick={() =>
                              props.onRunAction(
                                "upgrade-denext-runtime-latest",
                              )}
                          >
                            Use {heldRuntime} Now
                          </button>
                        )}
                        {snapshot.denext.updateAvailable && (
                          <button
                            type="button"
                            class="btn-primary"
                            data-testid="updates-upgrade-denext-cli"
                            onClick={() =>
                              props.onRunAction("upgrade-denext-cli")}
                          >
                            Upgrade Denext CLI
                          </button>
                        )}
                        {!snapshot.denext.runtime.upgradeAvailable && (
                          <button
                            type="button"
                            class="btn-quiet"
                            title="Run denext runtime upgrade"
                            onClick={() =>
                              props.onRunAction("upgrade-denext-runtime")}
                          >
                            Check Runtime Channel
                          </button>
                        )}
                      </>
                    )}
                  <button
                    type="button"
                    class="btn-quiet"
                    onClick={() => props.onOpenUrl(snapshot.denext.releaseUrl)}
                  >
                    Releases
                  </button>
                </div>
              </div>
            );
          })()}

          {/* Fleet */}
          <div class="updates-card" data-testid="updates-card-fleet">
            <div class="updates-card-top">
              <strong>Fleet</strong>
              <span
                class={`updates-badge ${
                  !snapshot.fleet.installed
                    ? "is-missing"
                    : snapshot.fleet.updateAvailable
                    ? "is-update"
                    : "is-ok"
                }`}
              >
                {!snapshot.fleet.installed
                  ? "Not installed"
                  : snapshot.fleet.updateAvailable
                  ? `Update: v${snapshot.fleet.latestVersion}`
                  : "Up to date"}
              </span>
            </div>
            <div class="updates-meta">
              {snapshot.fleet.installed
                ? (
                  <>
                    Installed:{" "}
                    <code>
                      v{snapshot.fleet.installedVersion ?? "installed"}
                    </code>
                    {snapshot.fleet.latestVersion && (
                      <>
                        {" · "}Latest:{" "}
                        <code>v{snapshot.fleet.latestVersion}</code>
                      </>
                    )}
                  </>
                )
                : (
                  <>
                    CI &amp; runner control tower
                    {snapshot.fleet.latestVersion
                      ? ` (latest v${snapshot.fleet.latestVersion})`
                      : ""}
                  </>
                )}
            </div>
            <div class="updates-actions">
              {!snapshot.fleet.installed
                ? (
                  <button
                    type="button"
                    class="btn-primary"
                    data-testid="updates-install-fleet"
                    onClick={() => props.onRunAction("install-fleet")}
                  >
                    Install Fleet
                  </button>
                )
                : snapshot.fleet.updateAvailable
                ? (
                  <button
                    type="button"
                    class="btn-primary"
                    data-testid="updates-upgrade-fleet"
                    onClick={() => props.onRunAction("upgrade-fleet")}
                  >
                    Upgrade Fleet
                  </button>
                )
                : null}
              <button
                type="button"
                class="btn-quiet"
                onClick={() => props.onOpenUrl(snapshot.fleet.releaseUrl)}
              >
                Releases
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
