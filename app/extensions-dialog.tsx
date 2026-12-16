// Browser Wave 4: Browser Extensions Manager modal (macOS 15.4+ WKWebExtension & Windows WebView2).
//
// Lets users load unpacked extensions into the active browser profile partition, toggle them on/off,
// trigger extension popups on the focused web tile, and remove installed extensions.

import { useCallback, useEffect, useState } from "denext";
import { Modal } from "./modal.tsx";
import type { WebEngine, WebExtensionInfo } from "../lib/web/engine.ts";
import {
  sanitizeExtensionPath,
  sortExtensions,
} from "../lib/web/extensions.ts";

export interface ExtensionsDialogProps {
  engine: WebEngine | null;
  focusedNativeViewId?: string;
  onClose(): void;
}

export function ExtensionsDialog(props: ExtensionsDialogProps) {
  const api = props.engine?.extensions;
  const supported = props.engine?.capabilities.extensions === true &&
    Boolean(api);
  const [items, setItems] = useState<WebExtensionInfo[]>([]);
  const [loading, setLoading] = useState(supported);
  const [pathDraft, setPathDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!api || !supported) {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await api.list();
      setItems(sortExtensions(list));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [api, supported]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const loadUnpacked = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (!api) return;
    const clean = sanitizeExtensionPath(pathDraft);
    if (!clean) {
      setError("Enter a valid path to an unpacked extension folder.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const ext = await api.load(clean);
      setPathDraft("");
      setNotice(`Loaded ${ext.name} v${ext.version}`);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleEnabled = async (ext: WebExtensionInfo) => {
    if (!api) return;
    setError(null);
    try {
      await api.setEnabled(ext.id, !ext.enabled);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const removeExt = async (ext: WebExtensionInfo) => {
    if (!api) return;
    setError(null);
    try {
      await api.remove(ext.id);
      setNotice(`Removed ${ext.name}`);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const openPopup = async (ext: WebExtensionInfo) => {
    if (!api || !props.focusedNativeViewId) return;
    setError(null);
    try {
      await api.openPopup(ext.id, props.focusedNativeViewId);
      props.onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <Modal
      label="Browser Extensions"
      onClose={props.onClose}
      testid="extensions-dialog"
      class="rmd-dialog extensions-dialog"
    >
      <div class="dialog-head">
        <span class="dialog-title">Browser Extensions</span>
        <button
          type="button"
          class="dialog-close"
          aria-label="Close"
          onClick={props.onClose}
        >
          ×
        </button>
      </div>

      <div class="rmd-dialog-body">
        {!supported
          ? (
            <p class="field-hint" data-testid="extensions-unsupported">
              Browser extensions require a native WebKit (macOS 15.4+
              WKWebExtension) or Windows WebView2 runtime with Denext 4.31+.
            </p>
          )
          : (
            <>
              <form
                class="rmd-inline-group"
                onSubmit={(e) => void loadUnpacked(e)}
              >
                <input
                  type="text"
                  class="field-input"
                  data-testid="extension-path-input"
                  placeholder="Path to unpacked extension folder (manifest.json)…"
                  value={pathDraft}
                  onInput={(e) =>
                    setPathDraft((e.currentTarget as HTMLInputElement).value)}
                />
                <button
                  type="submit"
                  class="btn-primary"
                  data-testid="extension-load-btn"
                  disabled={busy || !pathDraft.trim()}
                >
                  {busy ? "Loading…" : "Load Unpacked"}
                </button>
              </form>

              {error && (
                <div
                  class="rmd-error"
                  role="alert"
                  data-testid="extensions-error"
                >
                  {error}
                </div>
              )}
              {notice && (
                <div class="field-hint" data-testid="extensions-notice">
                  {notice}
                </div>
              )}

              <div class="rmd-device-list" data-testid="extensions-list">
                {loading && (
                  <p class="field-hint">Loading installed extensions…</p>
                )}
                {!loading && items.length === 0 && (
                  <p class="field-hint">
                    No browser extensions loaded in this profile yet. Enter an
                    unpacked WebExtension directory containing{" "}
                    <code>manifest.json</code> above.
                  </p>
                )}
                {items.map((ext) => (
                  <div
                    class="rmd-device-row"
                    data-testid="extension-row"
                    key={ext.id}
                  >
                    <div class="rmd-device-info">
                      <div class="rmd-device-name">
                        <strong>{ext.name}</strong>
                        <span class="remote-pill">v{ext.version}</span>
                        <span
                          class={`tm-health-pill ${
                            ext.enabled
                              ? "tm-health-running"
                              : "tm-health-stopped"
                          }`}
                        >
                          {ext.enabled ? "enabled" : "disabled"}
                        </span>
                      </div>
                      <div class="rmd-device-meta">
                        <code>{ext.id}</code>
                        {ext.path && (
                          <>
                            {" · "}
                            <code>{ext.path}</code>
                          </>
                        )}
                      </div>
                    </div>
                    <div class="rmd-inline-group">
                      {ext.hasPopup && ext.enabled &&
                        props.focusedNativeViewId && (
                        <button
                          type="button"
                          class="btn-quiet"
                          data-testid="extension-popup-btn"
                          onClick={() => void openPopup(ext)}
                        >
                          Popup
                        </button>
                      )}
                      <button
                        type="button"
                        class="btn-quiet"
                        data-testid="extension-toggle-btn"
                        onClick={() => void toggleEnabled(ext)}
                      >
                        {ext.enabled ? "Disable" : "Enable"}
                      </button>
                      <button
                        type="button"
                        class="btn-quiet"
                        data-testid="extension-remove-btn"
                        onClick={() => void removeExt(ext)}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
      </div>
    </Modal>
  );
}
