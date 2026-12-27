// Installed Web Apps / PWAs page (`app://apps`), rendered locally inside a web tile.
//
// Shows every installed Qutty Web App with its icon, domain, last-used time, one-click launch in
// a standalone app window, open in a workspace tile, reveal the Qutty Apps OS folder, and
// uninstall (which also removes the macOS `.app` / Linux `.desktop` / Windows `.lnk` shim).

import { useMemo, useState } from "denext";
import { monogram } from "../lib/web/bookmarks.ts";
import type { InstalledPwa } from "../lib/web/pwa.ts";
import { WebIcon } from "./web-icons.tsx";
import type { WebTileView } from "./web-tile.tsx";

function formatDate(ms: number | null): string {
  if (!ms) return "Never opened";
  return new Date(ms).toLocaleDateString([], {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function PwaAppsPage(props: { view: WebTileView }) {
  const { view } = props;
  const apps = view.installedPwas;
  const [query, setQuery] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return apps;
    return apps.filter((a) =>
      a.name.toLowerCase().includes(q) ||
      a.host.toLowerCase().includes(q) ||
      a.startUrl.toLowerCase().includes(q)
    );
  }, [apps, query]);

  const launch = (app: InstalledPwa) => {
    view.launchPwa(app.id);
  };

  return (
    <div class="pwa-apps-page" data-testid="pwa-apps-page">
      <header class="pwa-apps-head">
        <div class="pwa-apps-title-group">
          <span class="pwa-apps-badge" aria-hidden="true">
            <WebIcon name="apps" size={16} />
          </span>
          <div>
            <h1>Installed Apps</h1>
            <p class="pwa-apps-sub">
              Web apps installed from Qutty open in their own standalone windows
              and share your browser logins &amp; passkeys.
            </p>
          </div>
        </div>
        <div class="pwa-apps-head-actions">
          <div class="pwa-apps-search">
            <WebIcon name="search" size={13} />
            <input
              type="search"
              placeholder="Search installed apps"
              aria-label="Search installed apps"
              value={query}
              onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
            />
          </div>
          {view.revealPwaAppsFolder && (
            <button
              type="button"
              class="btn-quiet"
              data-testid="pwa-apps-reveal-folder"
              onClick={view.revealPwaAppsFolder}
            >
              <WebIcon name="folder" size={13} />
              <span>Open Apps Folder</span>
            </button>
          )}
        </div>
      </header>

      {filtered.length === 0
        ? (
          <div class="pwa-apps-empty" data-testid="pwa-apps-empty">
            <WebIcon name="installApp" size={28} />
            <h2>
              {apps.length === 0 ? "No apps installed yet" : "No matching apps"}
            </h2>
            <p>
              {apps.length === 0
                ? "Visit any web app (like YouTube Music, Linear, or GitHub) and click the Install App icon in the address bar or open the page menu (⋯) → Install Page as App…"
                : "Try a different search term."}
            </p>
          </div>
        )
        : (
          <div class="pwa-apps-grid" data-testid="pwa-apps-grid">
            {filtered.map((app) => (
              <article
                class="pwa-app-card"
                key={app.id}
                data-testid="pwa-app-card"
                data-pwa-id={app.id}
              >
                <div
                  class="pwa-app-card-main"
                  onClick={() => launch(app)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      launch(app);
                    }
                  }}
                >
                  <div
                    class="pwa-app-icon"
                    style={app.backgroundColor
                      ? { background: app.backgroundColor }
                      : undefined}
                  >
                    {app.iconDataUrl
                      ? <img src={app.iconDataUrl} alt="" />
                      : <span>{monogram(app.name, app.startUrl)}</span>}
                  </div>
                  <div class="pwa-app-meta">
                    <h3 title={app.name}>{app.name}</h3>
                    <span class="pwa-app-host" title={app.startUrl}>
                      {app.host}
                    </span>
                    <span class="pwa-app-dates">
                      {app.lastLaunchedAt
                        ? `Last opened ${formatDate(app.lastLaunchedAt)}`
                        : `Installed ${formatDate(app.installedAt)}`}
                    </span>
                  </div>
                </div>

                <div class="pwa-app-actions">
                  <button
                    type="button"
                    class="btn-primary pwa-app-open"
                    data-testid="pwa-app-launch"
                    onClick={() => launch(app)}
                  >
                    Open App
                  </button>
                  <button
                    type="button"
                    class="btn-quiet"
                    data-testid="pwa-app-open-tile"
                    title="Open in a workspace web tile"
                    onClick={() => view.openUrl(app.startUrl, "tile")}
                  >
                    In Tile
                  </button>
                  {confirmId === app.id
                    ? (
                      <>
                        <button
                          type="button"
                          class="btn-quiet is-danger"
                          data-testid="pwa-app-uninstall-confirm"
                          onClick={() => {
                            setConfirmId(null);
                            view.uninstallPwa(app.id);
                          }}
                        >
                          Remove
                        </button>
                        <button
                          type="button"
                          class="btn-quiet"
                          onClick={() => setConfirmId(null)}
                        >
                          Cancel
                        </button>
                      </>
                    )
                    : (
                      <button
                        type="button"
                        class="btn-quiet"
                        data-testid="pwa-app-uninstall"
                        onClick={() => setConfirmId(app.id)}
                      >
                        Uninstall
                      </button>
                    )}
                </div>
              </article>
            ))}
          </div>
        )}
    </div>
  );
}
