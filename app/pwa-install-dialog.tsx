// Chrome-style "Install app" modal for installing a Web App / PWA into Qutty Apps.
//
// Shows the site icon + origin flowing into the Qutty Apps folder (matching Chrome's macOS
// "Install app" dialog), lets the user customize the app name and choose whether to create an OS
// shortcut (`~/Applications/Qutty Apps/`, `.desktop`, or Start Menu `.lnk`) and open the
// standalone PWA window immediately.

import { useEffect, useRef, useState } from "denext";
import { monogram } from "../lib/web/bookmarks.ts";
import type {
  PwaInstallRequest,
  PwaManifestCandidate,
} from "../lib/web/pwa.ts";
import { Modal } from "./modal.tsx";

export interface PwaInstallDialogProps {
  candidate: PwaManifestCandidate;
  desktop: boolean;
  platform: "mac" | "other" | "win";
  profile: string;
  onCancel(): void;
  onInstall(req: PwaInstallRequest): Promise<void>;
}

function appsFolderLabel(platform: "mac" | "other" | "win"): string {
  if (platform === "mac") return "Qutty Apps";
  if (platform === "win") return "Start Menu Apps";
  return "Desktop Apps";
}

function osShortcutHint(platform: "mac" | "other" | "win"): string {
  if (platform === "mac") {
    return "Add to ~/Applications/Qutty Apps (Spotlight & Dock)";
  }
  if (platform === "win") {
    return "Add shortcut to Start Menu (Qutty Apps)";
  }
  return "Add desktop launcher (~/.local/share/applications)";
}

export function PwaInstallDialog(props: PwaInstallDialogProps) {
  const { candidate, desktop, platform, profile, onCancel, onInstall } = props;
  const [name, setName] = useState(candidate.name);
  const [createOsShortcut, setCreateOsShortcut] = useState(desktop);
  const [openAfterInstall, setOpenAfterInstall] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const installBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    installBtnRef.current?.focus();
  }, []);

  const trimmedHost = candidate.host.length > 22
    ? `…${candidate.host.slice(candidate.host.length - 20)}`
    : candidate.host;

  const submit = async () => {
    if (busy) return;
    const cleanName = name.trim() || candidate.name || candidate.host;
    setBusy(true);
    setError("");
    try {
      await onInstall({
        name: cleanName,
        startUrl: candidate.startUrl,
        scope: candidate.scope,
        display: candidate.display,
        ...(candidate.themeColor ? { themeColor: candidate.themeColor } : {}),
        ...(candidate.backgroundColor
          ? { backgroundColor: candidate.backgroundColor }
          : {}),
        ...(candidate.iconDataUrl
          ? { iconDataUrl: candidate.iconDataUrl }
          : {}),
        ...(candidate.manifestUrl
          ? { manifestUrl: candidate.manifestUrl }
          : {}),
        profile,
        createOsShortcut: desktop && createOsShortcut,
        openAfterInstall,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      label="Install app"
      testid="pwa-install-dialog"
      class="pwa-install-modal"
      onClose={onCancel}
    >
      <div
        class="pwa-install-body"
        onKeyDown={(e) => {
          if (e.key === "Enter" && !busy) {
            const tag = (e.target as HTMLElement).tagName;
            if (tag !== "BUTTON") {
              e.preventDefault();
              void submit();
            }
          }
        }}
      >
        <div class="modal-head">
          <h2>Install app</h2>
        </div>

        <div class="pwa-install-hero" aria-hidden="true">
          <div class="pwa-install-tile">
            <div class="pwa-install-icon-box">
              {candidate.iconDataUrl || candidate.iconUrl
                ? (
                  <img
                    class="pwa-install-icon-img"
                    src={candidate.iconDataUrl || candidate.iconUrl}
                    alt=""
                  />
                )
                : (
                  <span class="pwa-install-icon-monogram">
                    {monogram(candidate.name, candidate.startUrl)}
                  </span>
                )}
            </div>
            <span class="pwa-install-caption" title={candidate.host}>
              {trimmedHost}
            </span>
          </div>

          <svg
            class="pwa-install-arrow"
            viewBox="0 0 48 32"
            width="44"
            height="28"
            fill="none"
          >
            <path
              d="M6 12h18V5l18 11-18 11v-7H6z"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-dasharray="4 3"
              stroke-linejoin="round"
            />
          </svg>

          <div class="pwa-install-tile">
            <div class="pwa-install-folder-box">
              <svg viewBox="0 0 48 40" width="46" height="38" fill="none">
                <path
                  d="M4 9a4 4 0 0 1 4-4h10.5l4 4H40a4 4 0 0 1 4 4v19a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V9z"
                  fill="var(--accent, #38bdf8)"
                  fill-opacity="0.22"
                  stroke="var(--accent, #38bdf8)"
                  stroke-width="2"
                />
                <rect
                  x="14"
                  y="16"
                  width="5"
                  height="5"
                  rx="1"
                  fill="var(--accent, #38bdf8)"
                  opacity="0.85"
                />
                <rect
                  x="21.5"
                  y="16"
                  width="5"
                  height="5"
                  rx="1"
                  fill="var(--accent, #38bdf8)"
                  opacity="0.85"
                />
                <rect
                  x="29"
                  y="16"
                  width="5"
                  height="5"
                  rx="1"
                  fill="var(--accent, #38bdf8)"
                  opacity="0.85"
                />
                <rect
                  x="14"
                  y="23.5"
                  width="5"
                  height="5"
                  rx="1"
                  fill="var(--accent, #38bdf8)"
                  opacity="0.85"
                />
                <rect
                  x="21.5"
                  y="23.5"
                  width="5"
                  height="5"
                  rx="1"
                  fill="var(--accent, #38bdf8)"
                  opacity="0.85"
                />
                <rect
                  x="29"
                  y="23.5"
                  width="5"
                  height="5"
                  rx="1"
                  fill="var(--accent, #38bdf8)"
                  opacity="0.85"
                />
              </svg>
            </div>
            <span class="pwa-install-caption">{appsFolderLabel(platform)}</span>
          </div>
        </div>

        <div class="pwa-install-fields">
          <label class="field">
            <span class="field-label">App name</span>
            <input
              type="text"
              class="input"
              data-testid="pwa-install-name"
              value={name}
              maxLength={120}
              disabled={busy}
              onInput={(e) => setName((e.target as HTMLInputElement).value)}
            />
          </label>
          {desktop && (
            <label class="field field-check">
              <input
                type="checkbox"
                data-testid="pwa-install-os-shortcut"
                checked={createOsShortcut}
                disabled={busy}
                onChange={(e) =>
                  setCreateOsShortcut((e.target as HTMLInputElement).checked)}
              />
              <span class="field-label">{osShortcutHint(platform)}</span>
            </label>
          )}
          <label class="field field-check">
            <input
              type="checkbox"
              data-testid="pwa-install-open-now"
              checked={openAfterInstall}
              disabled={busy}
              onChange={(e) =>
                setOpenAfterInstall((e.target as HTMLInputElement).checked)}
            />
            <span class="field-label">Open in standalone app window</span>
          </label>
          {error && (
            <p class="form-field-error" data-testid="pwa-install-error">
              {error}
            </p>
          )}
        </div>

        <div class="close-window-actions pwa-install-actions">
          <span class="close-window-gap" />
          <button
            type="button"
            class="btn-quiet"
            data-testid="pwa-install-cancel"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            class="btn-primary"
            data-testid="pwa-install-confirm"
            ref={installBtnRef}
            disabled={busy}
            onClick={() => void submit()}
          >
            {busy ? "Installing…" : "Install"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
