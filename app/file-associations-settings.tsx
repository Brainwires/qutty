// Settings → Links & web → Default document opener: sits right beside "Default browser" so users
// can associate Qutty as the OS default opener for supported document formats (.txt, .md, source
// code/config, .html/.htm/.svg, CSV/data/hex). Status refreshes automatically when the window
// regains focus (essential on Windows after confirming in Settings → Default apps).

import { useCallback, useEffect, useState } from "denext";
import type { PtyBackend } from "../lib/pty-client.ts";
import {
  ALL_FILE_ASSOCIATION_GROUP_IDS,
  type FileAssociationGroupId,
  type FileAssociationsStatus,
  fileAssociationsSummary,
  setAssociationsOutcomeText,
} from "../lib/file-associations.ts";

export interface FileAssociationsSettingsProps {
  backend: PtyBackend | null;
}

export function FileAssociationsSettingsSection(
  props: FileAssociationsSettingsProps,
) {
  const { backend } = props;
  const [status, setStatus] = useState<FileAssociationsStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState("");

  const refresh = useCallback(() => {
    if (!backend) return;
    backend.fileAssociationsStatus().then(
      (s) => setStatus(s),
      () => {},
    );
  }, [backend]);

  useEffect(() => {
    refresh();
    const onFocus = () => refresh();
    globalThis.addEventListener?.("focus", onFocus);
    return () => {
      globalThis.removeEventListener?.("focus", onFocus);
    };
  }, [refresh]);

  if (!backend) return null;

  const associate = async (
    groups: readonly FileAssociationGroupId[],
    key: string,
  ) => {
    setBusy(key);
    setNote("");
    try {
      const outcome = await backend.setFileAssociations(groups);
      setStatus(outcome.status);
      setNote(setAssociationsOutcomeText(outcome));
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div class="file-assoc-settings" data-testid="file-assoc-settings">
      <div class="field">
        <span class="field-label">Default document opener</span>
        <span class="field-hint" data-testid="file-assoc-summary">
          {status
            ? fileAssociationsSummary(status)
            : "Checking current OS document associations…"}
        </span>
        {status && !status.canSet && status.reason && (
          <span class="field-hint" data-testid="file-assoc-reason">
            {status.reason}
          </span>
        )}
        {status && status.canSet && !status.allDefault && (
          <div class="file-assoc-actions">
            <button
              type="button"
              class="btn-quiet"
              data-testid="file-assoc-set-all"
              disabled={busy !== null}
              onClick={() =>
                void associate(ALL_FILE_ASSOCIATION_GROUP_IDS, "all")}
            >
              {busy === "all"
                ? "Associating…"
                : "Associate all supported formats"}
            </button>
          </div>
        )}
        {note && (
          <span
            class="field-hint"
            role="status"
            data-testid="file-assoc-note"
          >
            {note}
          </span>
        )}
      </div>

      {status && (
        <div class="file-assoc-list" data-testid="file-assoc-list">
          {status.groups.map((g) => (
            <div
              key={g.id}
              class="file-assoc-row"
              data-testid={`file-assoc-row-${g.id}`}
              data-default={g.isDefault ? "true" : "false"}
            >
              <div class="file-assoc-info">
                <div class="file-assoc-title">
                  <span>{g.label}</span>
                  <span
                    class={`file-assoc-badge${
                      g.isDefault
                        ? " is-default"
                        : g.partial
                        ? " is-partial"
                        : ""
                    }`}
                    data-testid={`file-assoc-badge-${g.id}`}
                  >
                    {g.isDefault
                      ? "Qutty"
                      : g.partial
                      ? "Partial"
                      : g.currentHandler
                      ? g.currentHandler
                      : "System"}
                  </span>
                </div>
                <span class="file-assoc-exts">{g.summary}</span>
              </div>
              {status.canSet && !g.isDefault && (
                <button
                  type="button"
                  class="btn-quiet file-assoc-btn"
                  data-testid={`file-assoc-set-${g.id}`}
                  disabled={busy !== null}
                  onClick={() => void associate([g.id], g.id)}
                >
                  {busy === g.id ? "Setting…" : "Set Qutty"}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
