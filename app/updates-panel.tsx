// Settings → General → Updates & Brainwires Tools panel.
// Manages version checks, installs, and upgrades for Qutty, Denext (CLI + independent Runtime),
// and Fleet inside transparent Qutty terminal tiles.

import { useEffect, useState } from "denext";
import {
  buildUpdateActionPlan,
  type UpdateActionKind,
  type UpdatesSnapshot,
} from "../lib/updates/types.ts";

export interface UpdatesPanelProps {
  snapshot: UpdatesSnapshot | null;
  checking: boolean;
  onCheck(force: boolean): void;
  onRunAction(kind: UpdateActionKind): void;
  onOpenUrl(url: string): void;
}

export function UpdatesPanel(props: UpdatesPanelProps) {
  const { snapshot, checking } = props;
  const [requested, setRequested] = useState(false);

  useEffect(() => {
    if (!snapshot && !checking && !requested) {
      setRequested(true);
      props.onCheck(false);
    }
  }, [snapshot, checking, requested]);

  const canRun = (kind: UpdateActionKind) =>
    snapshot ? buildUpdateActionPlan(kind, snapshot) !== null : false;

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
          disabled={checking}
          onClick={() => props.onCheck(true)}
        >
          {checking ? "Checking…" : "Check for Updates"}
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
                  snapshot.qutty.updateAvailable ? "is-update" : "is-ok"
                }`}
              >
                {snapshot.qutty.updateAvailable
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
            <div class="updates-actions">
              {snapshot.qutty.updateAvailable && canRun("upgrade-qutty") && (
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
                        snapshot.denext.runtime.upgradeAvailable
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

            <div class="updates-subrow" data-testid="updates-denext-runtime">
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
                      <code>{snapshot.denext.runtime.channelAvailable}</code>
                    </>
                  )}
              </span>
              <span class="field-hint">
                Upgrades independently via signed channel without a full Denext
                CLI release.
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
                    {snapshot.denext.updateAvailable && (
                      <button
                        type="button"
                        class="btn-primary"
                        data-testid="updates-upgrade-denext-cli"
                        onClick={() => props.onRunAction("upgrade-denext-cli")}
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
