// Encrypted Workspace Backup & Sync Modal:
// - Tab 1: Export Encrypted Bundle (.qutty-backup.json, AES-256-GCM + PBKDF2-SHA256)
// - Tab 2: Import & Restore Bundle (inspect header, decrypt preview, merge vs replace)

import { useMemo, useRef, useState } from "denext";
import { Modal } from "./modal.tsx";
import {
  type ApplyBackupResult,
  applyWorkspaceBackupPayload,
  BACKUP_CATEGORIES,
  type BackupCategory,
  type BackupProfileMeta,
  type BackupSshHost,
  collectWorkspaceBackupPayload,
  countPayloadItemsByCategory,
  decryptWorkspaceBundle,
  encryptWorkspaceBundle,
  evaluatePassphraseStrength,
  inspectWorkspaceBundleHeader,
  PBKDF2_ITERATIONS,
  type WorkspaceBackupPayload,
  type WorkspaceBundleHeader,
} from "../lib/workspace/backup.ts";

export interface BackupDialogProps {
  /** Saved SSH hosts from workspace state (optional snapshot for export). */
  sshHosts?: readonly BackupSshHost[];
  /** Browser profiles metadata from workspace state (optional snapshot for export). */
  browserProfiles?: readonly BackupProfileMeta[];
  /** Called after a restore completes so the workspace can reload settings immediately. */
  onRestored(result: ApplyBackupResult): void;
  onClose(): void;
}

type DialogTab = "export" | "import";

const ALL_CATEGORIES: BackupCategory[] = BACKUP_CATEGORIES.map((c) => c.id);

function categoryLabel(id: BackupCategory): string {
  return BACKUP_CATEGORIES.find((c) => c.id === id)?.label ?? id;
}

function formatBundleDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function backupFilename(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${
    pad(d.getDate())
  }`;
  return `qutty-workspace-${stamp}.qutty-backup.json`;
}

function triggerJsonDownload(filename: string, content: string): void {
  const blob = new Blob([content], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function toggleCategory(
  list: readonly BackupCategory[],
  id: BackupCategory,
): BackupCategory[] {
  return list.includes(id) ? list.filter((c) => c !== id) : [...list, id];
}

function ExportTab(props: {
  sshHosts?: readonly BackupSshHost[];
  browserProfiles?: readonly BackupProfileMeta[];
}) {
  const [selected, setSelected] = useState<BackupCategory[]>(ALL_CATEGORIES);
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const previewCounts = useMemo(() => {
    const payload = collectWorkspaceBackupPayload(globalThis.localStorage, {
      categories: ALL_CATEGORIES,
      includeSecrets,
      ...(props.sshHosts ? { sshHosts: props.sshHosts } : {}),
      ...(props.browserProfiles
        ? { browserProfiles: props.browserProfiles }
        : {}),
    });
    return countPayloadItemsByCategory(payload);
  }, [includeSecrets, props.sshHosts, props.browserProfiles]);

  const strength = useMemo(
    () => evaluatePassphraseStrength(passphrase),
    [passphrase],
  );
  const mismatch = confirm.length > 0 && passphrase !== confirm;
  const selectedTotal = selected.reduce((s, c) => s + previewCounts[c], 0);
  const canExport = !busy && selected.length > 0 && passphrase.length > 0 &&
    passphrase === confirm;

  const buildEncrypted = async (): Promise<string | null> => {
    setError(null);
    setNotice(null);
    if (selected.length === 0) {
      setError("Select at least one category to export.");
      return null;
    }
    if (!passphrase) {
      setError("Enter a passphrase to encrypt this bundle.");
      return null;
    }
    if (passphrase !== confirm) {
      setError("Passphrases do not match.");
      return null;
    }
    setBusy(true);
    try {
      const payload = collectWorkspaceBackupPayload(globalThis.localStorage, {
        categories: selected,
        includeSecrets,
        ...(props.sshHosts ? { sshHosts: props.sshHosts } : {}),
        ...(props.browserProfiles
          ? { browserProfiles: props.browserProfiles }
          : {}),
      });
      return await encryptWorkspaceBundle(payload, passphrase);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to encrypt bundle");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const onDownload = async () => {
    const json = await buildEncrypted();
    if (!json) return;
    const filename = backupFilename();
    triggerJsonDownload(filename, json);
    setNotice(`Downloaded encrypted bundle (${filename}).`);
  };

  const onCopy = async () => {
    const json = await buildEncrypted();
    if (!json) return;
    try {
      await globalThis.navigator?.clipboard?.writeText(json);
      setNotice("Copied encrypted .qutty-backup.json to clipboard.");
    } catch {
      setError(
        "Clipboard write was blocked. Use Download Encrypted Bundle instead.",
      );
    }
  };

  return (
    <div class="backup-panel" data-testid="backup-export-panel">
      <div class="backup-section">
        <div class="backup-section-head">
          <span class="backup-section-title">
            Categories to include ({selected.length}/{ALL_CATEGORIES.length})
          </span>
          <div class="backup-inline-actions">
            <button
              type="button"
              class="btn-quiet"
              onClick={() => setSelected([...ALL_CATEGORIES])}
            >
              All
            </button>
            <button
              type="button"
              class="btn-quiet"
              onClick={() => setSelected([])}
            >
              None
            </button>
          </div>
        </div>
        <div class="backup-category-grid" data-testid="backup-export-cats">
          {BACKUP_CATEGORIES.map((cat) => {
            const checked = selected.includes(cat.id);
            const count = previewCounts[cat.id];
            return (
              <label
                class={`backup-category-card${checked ? " is-checked" : ""}`}
                key={cat.id}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  data-testid={`backup-cat-${cat.id}`}
                  onChange={() => setSelected((s) => toggleCategory(s, cat.id))}
                />
                <span class="backup-category-body">
                  <span class="backup-category-top">
                    <strong>{cat.label}</strong>
                    <span class="backup-count-pill">{count}</span>
                  </span>
                  <span class="backup-category-desc">{cat.description}</span>
                </span>
              </label>
            );
          })}
        </div>
      </div>

      <label class="field field-check backup-secret-opt">
        <input
          type="checkbox"
          checked={includeSecrets}
          data-testid="backup-include-secrets"
          onChange={(e) =>
            setIncludeSecrets((e.target as HTMLInputElement).checked)}
        />
        <span class="field-label">
          Include ephemeral tokens &amp; session secrets (off by default)
        </span>
      </label>

      <div class="backup-section">
        <div class="backup-section-head">
          <span class="backup-section-title">Encryption passphrase</span>
          <button
            type="button"
            class="btn-quiet"
            onClick={() => setShowPass((v) => !v)}
          >
            {showPass ? "Hide" : "Show"}
          </button>
        </div>
        <div class="backup-pass-grid">
          <label class="field">
            <span class="field-label">Passphrase</span>
            <input
              type={showPass ? "text" : "password"}
              class="backup-input"
              value={passphrase}
              placeholder="Enter a strong passphrase…"
              autoComplete="new-password"
              data-testid="backup-export-passphrase"
              onInput={(e) => setPassphrase(e.currentTarget.value)}
            />
          </label>
          <label class="field">
            <span class="field-label">Confirm passphrase</span>
            <input
              type={showPass ? "text" : "password"}
              class="backup-input"
              value={confirm}
              placeholder="Re-enter passphrase…"
              autoComplete="new-password"
              data-testid="backup-export-confirm"
              onInput={(e) => setConfirm(e.currentTarget.value)}
            />
          </label>
        </div>
        <div
          class="backup-strength"
          data-score={strength.score}
          data-testid="backup-pass-strength"
        >
          <div class="backup-strength-bars" aria-hidden="true">
            {[1, 2, 3, 4].map((step) => (
              <span
                key={step}
                class={strength.score >= step ? "is-lit" : ""}
              />
            ))}
          </div>
          <span class="backup-strength-label">{strength.label}</span>
          <span class="backup-strength-hint">{strength.hint}</span>
        </div>
        {mismatch && (
          <p class="backup-alert is-error" role="alert">
            Passphrases do not match.
          </p>
        )}
      </div>

      <p class="field-hint">
        Encrypted locally in your browser via WebCrypto AES-256-GCM +
        PBKDF2-SHA256 ({PBKDF2_ITERATIONS.toLocaleString()}{" "}
        iterations, random salt &amp; IV). {selectedTotal}{" "}
        item{selectedTotal === 1 ? "" : "s"} selected.
      </p>

      {error && (
        <p class="backup-alert is-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p class="backup-alert is-ok" role="status">
          {notice}
        </p>
      )}

      <div class="backup-footer">
        <button
          type="button"
          class="btn-quiet"
          disabled={!canExport}
          data-testid="backup-copy-btn"
          onClick={() => void onCopy()}
        >
          {busy ? "Encrypting…" : "Copy JSON"}
        </button>
        <button
          type="button"
          class="btn-primary"
          disabled={!canExport}
          data-testid="backup-download-btn"
          onClick={() => void onDownload()}
        >
          {busy ? "Encrypting…" : "Download Encrypted Bundle"}
        </button>
      </div>
    </div>
  );
}

function ImportTab(props: { onRestored(result: ApplyBackupResult): void }) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [bundleJson, setBundleJson] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [mode, setMode] = useState<"merge" | "replace">("merge");
  const [decrypted, setDecrypted] = useState<WorkspaceBackupPayload | null>(
    null,
  );
  const [restoreCats, setRestoreCats] = useState<BackupCategory[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ApplyBackupResult | null>(null);

  const inspection = useMemo((): {
    header: WorkspaceBundleHeader | null;
    error: string | null;
  } => {
    const trimmed = bundleJson.trim();
    if (!trimmed) return { header: null, error: null };
    try {
      return { header: inspectWorkspaceBundleHeader(trimmed), error: null };
    } catch (err) {
      return {
        header: null,
        error: err instanceof Error ? err.message : "Invalid backup bundle.",
      };
    }
  }, [bundleJson]);

  const decryptedCounts = useMemo(
    () => (decrypted ? countPayloadItemsByCategory(decrypted) : null),
    [decrypted],
  );

  const onSourceChange = (text: string) => {
    setBundleJson(text);
    setDecrypted(null);
    setRestoreCats([]);
    setError(null);
    setResult(null);
  };

  const onFilePick = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      onSourceChange(text);
    } catch {
      setError("Could not read the selected file.");
    }
  };

  const onDecrypt = async () => {
    setError(null);
    setResult(null);
    setBusy(true);
    try {
      const payload = await decryptWorkspaceBundle(
        bundleJson.trim(),
        passphrase,
      );
      setDecrypted(payload);
      setRestoreCats([...payload.categories]);
    } catch (err) {
      setDecrypted(null);
      setError(
        err instanceof Error ? err.message : "Failed to decrypt bundle.",
      );
    } finally {
      setBusy(false);
    }
  };

  const onRestore = () => {
    if (!decrypted || !globalThis.localStorage) return;
    setError(null);
    const applied = applyWorkspaceBackupPayload(
      globalThis.localStorage,
      decrypted,
      {
        mode,
        categories: restoreCats,
      },
    );
    setResult(applied);
    props.onRestored(applied);
  };

  return (
    <div class="backup-panel" data-testid="backup-import-panel">
      <div class="backup-section">
        <div class="backup-section-head">
          <span class="backup-section-title">Load .qutty-backup.json</span>
          <div class="backup-inline-actions">
            <input
              ref={fileRef}
              type="file"
              accept=".json,.qutty-backup.json,application/json"
              class="backup-file-hidden"
              onChange={(e) => {
                const f = (e.target as HTMLInputElement).files?.[0];
                void onFilePick(f);
              }}
            />
            <button
              type="button"
              class="btn-quiet"
              data-testid="backup-upload-btn"
              onClick={() => fileRef.current?.click()}
            >
              Choose File…
            </button>
            {bundleJson && (
              <button
                type="button"
                class="btn-quiet"
                onClick={() => onSourceChange("")}
              >
                Clear
              </button>
            )}
          </div>
        </div>
        <textarea
          class="backup-textarea"
          rows={4}
          value={bundleJson}
          placeholder='Paste .qutty-backup.json contents here or click "Choose File…"'
          data-testid="backup-import-textarea"
          onInput={(e) => onSourceChange(e.currentTarget.value)}
        />
      </div>

      {inspection.error && (
        <p class="backup-alert is-error" role="alert">
          {inspection.error}
        </p>
      )}

      {inspection.header && (
        <div class="backup-header-card" data-testid="backup-header-preview">
          <div class="backup-header-meta">
            <span>
              <strong>Created:</strong>{" "}
              {formatBundleDate(inspection.header.createdAt)}
            </span>
            <span>
              <strong>Items:</strong> {inspection.header.summary.itemCount}
            </span>
            <span>
              <strong>Cipher:</strong> AES-256-GCM · {inspection.header.kdf} (
              {inspection.header.iterations.toLocaleString()})
            </span>
          </div>
          <div class="backup-pill-row">
            {inspection.header.summary.categories.map((cat) => (
              <span class="backup-cat-pill" key={cat}>
                {categoryLabel(cat)}
              </span>
            ))}
          </div>
        </div>
      )}

      {inspection.header && (
        <div class="backup-decrypt-row">
          <input
            type="password"
            class="backup-input"
            value={passphrase}
            placeholder="Enter bundle passphrase…"
            autoComplete="current-password"
            data-testid="backup-import-passphrase"
            onInput={(e) => setPassphrase(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && passphrase && !busy) {
                void onDecrypt();
              }
            }}
          />
          <button
            type="button"
            class="btn-quiet"
            disabled={busy || !passphrase}
            data-testid="backup-decrypt-btn"
            onClick={() => void onDecrypt()}
          >
            {busy ? "Decrypting…" : "Decrypt & Preview"}
          </button>
        </div>
      )}

      {error && (
        <p class="backup-alert is-error" role="alert">
          {error}
        </p>
      )}

      {decrypted && decryptedCounts && (
        <div class="backup-section" data-testid="backup-decrypted-preview">
          <div class="backup-section-head">
            <span class="backup-section-title">Decrypted preview</span>
            <div
              class="segmented"
              role="radiogroup"
              aria-label="Restore mode"
            >
              <button
                type="button"
                role="radio"
                aria-checked={mode === "merge"}
                class={mode === "merge" ? "is-active" : ""}
                data-testid="backup-mode-merge"
                onClick={() =>
                  setMode("merge")}
              >
                Merge
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={mode === "replace"}
                class={mode === "replace" ? "is-active" : ""}
                data-testid="backup-mode-replace"
                onClick={() =>
                  setMode("replace")}
              >
                Replace
              </button>
            </div>
          </div>
          <p class="field-hint">
            {mode === "merge"
              ? "Merge preserves existing local entries and adds missing items from the bundle."
              : "Replace clears existing local data for the selected categories before restoring."}
          </p>
          <div class="backup-preview-list">
            {decrypted.categories.map((cat) => {
              const checked = restoreCats.includes(cat);
              return (
                <label class="backup-preview-row" key={cat}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setRestoreCats((list) => toggleCategory(list, cat))}
                  />
                  <span>{categoryLabel(cat)}</span>
                  <span class="backup-count-pill">{decryptedCounts[cat]}</span>
                </label>
              );
            })}
          </div>
        </div>
      )}

      {result && (
        <p
          class="backup-alert is-ok"
          role="status"
          data-testid="backup-restore-result"
        >
          Workspace restored: {result.restoredKeys.length} key
          {result.restoredKeys.length === 1 ? "" : "s"} updated,{" "}
          {result.skippedKeys.length} skipped.
        </p>
      )}

      <div class="backup-footer">
        <button
          type="button"
          class="btn-primary"
          disabled={!decrypted || restoreCats.length === 0}
          data-testid="backup-restore-btn"
          onClick={onRestore}
        >
          Restore Workspace
        </button>
      </div>
    </div>
  );
}

export function BackupDialog(props: BackupDialogProps) {
  const [tab, setTab] = useState<DialogTab>("export");

  return (
    <Modal
      label="Workspace Encrypted Backup & Sync"
      onClose={props.onClose}
      testid="backup-dialog"
      class="backup-dialog"
    >
      <div class="dialog-head">
        <span class="dialog-title">Workspace Encrypted Backup &amp; Sync</span>
        <button
          type="button"
          class="dialog-close"
          aria-label="Close"
          onClick={props.onClose}
        >
          ×
        </button>
      </div>
      <div class="backup-tabs" role="tablist" aria-label="Backup actions">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "export"}
          class={`backup-tab${tab === "export" ? " is-active" : ""}`}
          data-testid="backup-tab-export"
          onClick={() => setTab("export")}
        >
          Export Encrypted Bundle
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "import"}
          class={`backup-tab${tab === "import" ? " is-active" : ""}`}
          data-testid="backup-tab-import"
          onClick={() => setTab("import")}
        >
          Import &amp; Restore Bundle
        </button>
      </div>
      <div class="backup-body">
        {tab === "export"
          ? (
            <ExportTab
              {...(props.sshHosts ? { sshHosts: props.sshHosts } : {})}
              {...(props.browserProfiles
                ? { browserProfiles: props.browserProfiles }
                : {})}
            />
          )
          : <ImportTab onRestored={props.onRestored} />}
      </div>
    </Modal>
  );
}
