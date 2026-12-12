// The site settings popover, opened from the address bar's padlock / "Not secure" button
// (app/web-chrome.tsx): shows connection security (HTTPS vs HTTP), per-site permissions
// (lib/web/site-permissions.ts), per-site zoom controls, and a shortcut to Clear Browsing Data.
// An HTML overlay while open so a native web view shows its snapshot beneath.
//
// Keyboard: Escape closes; Tab stays inside the popover. Clicking outside closes it.

import { useEffect, useRef, useState } from "denext";
import { recordIf } from "../lib/web/private.ts";
import {
  forgetPermission,
  type PermissionDecision,
  permissionName,
  setSitePermission,
  siteHasRememberedPermissions,
  sitePermissionRows,
} from "../lib/web/site-permissions.ts";
import { hostLabel, parseWebUrl } from "../lib/web/url.ts";
import { zoomLabel } from "../lib/web/zoom.ts";
import { useHtmlOverlay } from "./use-html-overlay.ts";
import {
  trapTabKey,
  useOutsidePointerClose,
  usePopoverPosition,
} from "./use-popover.ts";
import { WebIcon } from "./web-icons.tsx";
import type { Anchor } from "./web-menu.tsx";
import {
  openWebDialog,
  recording,
  sitePermissionsStore,
  useSynced,
} from "./web-stores.ts";
import type { WebTileView } from "./web-tile.tsx";

export interface SiteSettingsPopoverProps {
  view: WebTileView;
  anchor: Anchor;
  /** The padlock button that toggles this popover (pointerdown on it lets click toggle). */
  toggleRef: { current: HTMLElement | null };
  onClose(): void;
}

const FOCUSABLE = "select:not(:disabled), button:not(:disabled)";

export function SiteSettingsPopover(props: SiteSettingsPopoverProps) {
  useHtmlOverlay();
  const { view } = props;
  const parsed = parseWebUrl(view.url);
  const stored = useSynced(sitePermissionsStore);
  const ref = useRef<HTMLDivElement | null>(null);
  const [cleared, setCleared] = useState(false);
  const pos = usePopoverPosition(ref, props.anchor, "left");
  const closeRef = useRef(props.onClose);
  closeRef.current = props.onClose;

  useOutsidePointerClose(ref, closeRef, props.toggleRef);

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
  }, []);

  if (!parsed) return null;
  const secure = parsed.protocol === "https:";
  const host = hostLabel(view.url);
  const rows = sitePermissionRows(stored, view.url);
  const hasRemembered = siteHasRememberedPermissions(stored, view.url);

  const onPermissionChange = (kind: string, decision: PermissionDecision) => {
    recordIf(
      recording.siteSettings,
      sitePermissionsStore,
      (p) => setSitePermission(p, view.url, kind, decision),
    );
  };

  return (
    <div
      ref={ref}
      class="site-popover"
      role="dialog"
      aria-label={`Site settings for ${host}`}
      data-testid="site-popover"
      data-secure={secure ? "true" : "false"}
      style={{
        left: `${pos?.left ?? -9999}px`,
        top: `${pos?.top ?? -9999}px`,
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          props.onClose();
        } else if (e.key === "Tab") {
          trapTabKey(e, ref.current, FOCUSABLE);
        }
      }}
    >
      <div class="site-popover-head">
        <span class="site-popover-host" title={parsed.origin}>
          {host}
        </span>
        <button
          type="button"
          class="web-btn"
          data-testid="site-popover-close"
          aria-label="Close site settings"
          onClick={props.onClose}
        >
          <WebIcon name="close" size={12} />
        </button>
      </div>

      <div
        class={`site-popover-security${secure ? " is-secure" : " is-insecure"}`}
        data-testid="site-info-security"
      >
        <WebIcon name={secure ? "lock" : "warn"} size={13} />
        <div class="site-popover-sec-text">
          <div class="site-popover-sec-title">
            {secure ? "Connection is secure" : "Connection is not secure"}
          </div>
          <div class="site-popover-sec-hint">
            {secure
              ? "Your connection to this site is encrypted (HTTPS)."
              : "Information sent on this page is not encrypted."}
          </div>
        </div>
      </div>

      <div class="site-popover-section" data-testid="site-info-permissions">
        <div class="site-popover-label">Permissions</div>
        {rows.map((row) => (
          <label class="site-popover-row" key={row.kind}>
            <span>{permissionName(row.kind)}</span>
            <select
              data-testid="site-info-perm-select"
              data-kind={row.kind}
              aria-label={permissionName(row.kind)}
              disabled={view.privateWindow}
              value={row.decision}
              onChange={(e) =>
                onPermissionChange(
                  row.kind,
                  (e.target as HTMLSelectElement).value as PermissionDecision,
                )}
            >
              <option value="ask">Ask (default)</option>
              <option value="allow">Allow</option>
              <option value="deny">Block</option>
            </select>
          </label>
        ))}
        {view.privateWindow && (
          <div class="site-popover-hint" data-testid="site-info-private-hint">
            Private window: site permissions are not saved.
          </div>
        )}
        {!view.privateWindow && hasRemembered && (
          <button
            type="button"
            class="btn-quiet site-popover-reset"
            data-testid="site-info-reset-perms"
            onClick={() =>
              sitePermissionsStore.set(
                forgetPermission(sitePermissionsStore.get(), view.url),
              )}
          >
            Reset permissions
          </button>
        )}
      </div>

      {view.blocking && (
        <div class="site-popover-zoom" data-testid="site-info-blocking">
          <span class="site-popover-label">Content blocking</span>
          <button
            type="button"
            class="btn-quiet"
            data-testid="site-info-blocking-toggle"
            aria-pressed={!view.blocking.allowed}
            onClick={view.toggleSiteBlocking}
          >
            {view.blocking.allowed ? "Paused on this site" : "Blocking active"}
          </button>
        </div>
      )}

      {view.can.zoom && (
        <div class="site-popover-zoom" data-testid="site-info-zoom">
          <span class="site-popover-label">Zoom</span>
          <div class="site-popover-zoom-ctl">
            <button
              type="button"
              class="btn-quiet"
              data-testid="site-info-zoom-out"
              aria-label="Zoom out"
              onClick={() =>
                view.zoomBy(-1)}
            >
              −
            </button>
            <button
              type="button"
              class="btn-quiet site-popover-zoom-val"
              data-testid="site-info-zoom-reset"
              title="Reset zoom to 100%"
              disabled={view.zoom === 1}
              onClick={view.zoomReset}
            >
              {zoomLabel(view.zoom)}
            </button>
            <button
              type="button"
              class="btn-quiet"
              data-testid="site-info-zoom-in"
              aria-label="Zoom in"
              onClick={() =>
                view.zoomBy(1)}
            >
              +
            </button>
          </div>
        </div>
      )}

      <div class="site-popover-actions">
        <button
          type="button"
          class="btn-quiet"
          data-testid="site-info-clear-site"
          disabled={cleared}
          onClick={() => {
            void view.clearSiteData().then(() => setCleared(true));
          }}
        >
          {cleared ? "Site data cleared" : "Clear site data"}
        </button>
        <button
          type="button"
          class="btn-quiet"
          data-testid="site-info-clear-data"
          onClick={() => {
            props.onClose();
            openWebDialog({ kind: "history", clear: true });
          }}
        >
          Clear browsing data…
        </button>
      </div>
    </div>
  );
}
