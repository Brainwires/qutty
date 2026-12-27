// Client shell for a standalone installed PWA window (`/pwa?id=<id>`).
//
// Features:
// - Minimal, draggable app title bar tinted with the app's `themeColor` (and macOS traffic-light
//   inset padding on macOS).
// - Back, Forward, Reload/Stop, App Title + Host, Copy Link, and Overflow menu (Open in Qutty,
//   Show in Qutty Apps Folder, Uninstall App).
// - Full-bleed native WebView sharing Qutty's persistent browser profile partition so logins,
//   cookies, content blocking, and passkeys work seamlessly.
// - Instant media teardown on window close so WebKit audio stops immediately.

import { useCallback, useEffect, useRef, useState } from "denext";
import { desktopExtension, onDesktopEvent } from "denext/desktop/client";
import {
  closeWindow,
  makeWindowDraggable,
  setWindowTitle,
} from "denext/desktop/window";
import { isDesktop } from "../../lib/pty-client.ts";
import {
  blankShieldTimeoutMs,
  createBlankShield,
  isBlankShieldActive,
  reduceBlankShield,
} from "../../lib/web/blank-shield.ts";
import {
  detectWebEngine,
  IframeEngine,
  type WebEngine,
  type WebLoadState,
  type WebViewHandle,
} from "../../lib/web/engine.ts";
import { denextWebViews } from "../../lib/web/native-engine.ts";
import { webPartitionOf } from "../web-stores.ts";
import type { InstalledPwa } from "../../lib/web/pwa.ts";
import {
  createDesktopPwa,
  demoPwaClient,
  type PwaClient,
} from "../../lib/web/pwa-client.ts";
import { hostLabel } from "../../lib/web/url.ts";
import { detectKeyPlatform } from "../../lib/workspace/keys.ts";
import { WebIcon } from "../web-icons.tsx";
import { type Anchor, type MenuEntry, PopupMenu } from "../web-menu.tsx";

const SILENCE_SCRIPT = `(() => {
  const els = document.querySelectorAll("audio, video");
  for (let i = 0; i < els.length; i++) {
    try { els[i].muted = true; els[i].pause(); els[i].removeAttribute("src"); els[i].load(); } catch (_) {}
  }
})()`;

function readPwaIdFromLocation(): string {
  try {
    return new URLSearchParams(globalThis.location?.search ?? "").get("id") ??
      "";
  } catch {
    return "";
  }
}

export function PwaWindow() {
  const [pwa, setPwa] = useState<InstalledPwa | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [engine, setEngine] = useState<WebEngine | null>(null);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [load, setLoad] = useState<WebLoadState>("loading");
  const [canBack, setCanBack] = useState(false);
  const [canForward, setCanForward] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<Anchor | null>(null);
  const [copied, setCopied] = useState(false);
  const [platform] = useState(() => detectKeyPlatform());

  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<WebViewHandle | null>(null);
  const barRef = useRef<HTMLElement | null>(null);
  const clientRef = useRef<PwaClient | null>(null);

  if (!clientRef.current) {
    clientRef.current = isDesktop()
      ? createDesktopPwa(desktopExtension, onDesktopEvent)
      : demoPwaClient();
  }

  useEffect(() => {
    const id = readPwaIdFromLocation();
    if (!id) {
      setLoadingMeta(false);
      return;
    }
    let live = true;
    void clientRef.current!.get(id).then((found) => {
      if (!live) return;
      setPwa(found);
      if (found) {
        setUrl(found.startUrl);
        setTitle(found.name);
        document.title = found.name;
        if (isDesktop()) void setWindowTitle(found.name).catch(() => {});
      }
      setLoadingMeta(false);
    }, () => {
      if (live) setLoadingMeta(false);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!pwa) return;
    if (!isDesktop()) {
      setEngine(IframeEngine);
      return;
    }
    let live = true;
    const partition = webPartitionOf(pwa.profile);
    void detectWebEngine(denextWebViews, partition).then((e) => {
      if (live) setEngine(e);
    });
    return () => {
      live = false;
    };
  }, [pwa?.profile]);

  useEffect(() => {
    const bar = barRef.current;
    if (!bar || !isDesktop()) return;
    return makeWindowDraggable(bar);
  }, [pwa]);

  // Mount the full-bleed web view with dark blank-canvas shield and instant audio teardown.
  useEffect(() => {
    const host = hostRef.current;
    if (!pwa || !engine || !host) return;
    let alive = true;
    let view: WebViewHandle | null = null;
    let shield = createBlankShield(pwa.startUrl);
    let shieldTimer: ReturnType<typeof setTimeout> | null = null;
    const offs: (() => void)[] = [];

    const syncShield = () => {
      if (shieldTimer !== null) {
        clearTimeout(shieldTimer);
        shieldTimer = null;
      }
      const hidden = isBlankShieldActive(shield);
      if (view && engine.capabilities.drawsAboveHtml) {
        void view.setVisible(!hidden).catch(() => {});
      }
      const ms = blankShieldTimeoutMs(shield);
      if (ms !== null) {
        shieldTimer = setTimeout(() => {
          shieldTimer = null;
          shield = reduceBlankShield(shield, { type: "timeout" });
          if (view && engine.capabilities.drawsAboveHtml) {
            void view.setVisible(!isBlankShieldActive(shield)).catch(() => {});
          }
        }, ms);
      }
    };

    const startHidden = engine.capabilities.drawsAboveHtml === true;
    void engine.mount(host, pwa.startUrl, { visible: !startHidden }).then(
      (v) => {
        if (!alive) {
          void v.close();
          return;
        }
        view = v;
        viewRef.current = v;
        syncShield();

        offs.push(
          v.on("url", ({ url: nextUrl, canGoBack, canGoForward }) => {
            setUrl(nextUrl);
            setCanBack(canGoBack);
            setCanForward(canGoForward);
            shield = reduceBlankShield(shield, { type: "url", url: nextUrl });
            syncShield();
          }),
          v.on("title", ({ title: nextTitle }) => {
            const label = nextTitle || pwa.name;
            setTitle(label);
            document.title = label;
            if (isDesktop()) void setWindowTitle(label).catch(() => {});
          }),
          v.on("load", ({ state: s }) => {
            setLoad(s);
            shield = reduceBlankShield(shield, { type: "load", state: s });
            syncShield();
          }),
          v.on("new-window", ({ url: popupUrl }) => {
            // Keep navigation inside the app window when same-origin, else navigate inline.
            void v.navigate(popupUrl).catch(() => {});
          }),
        );
      },
    ).catch((err) => console.warn("pwa window: mount failed", err));

    const silenceBeforeUnload = () => {
      const v = viewRef.current;
      if (!v) return;
      void v.setMuted?.(true).catch(() => {});
      void v.setNowPlaying?.(null).catch(() => {});
      if (engine.capabilities.evaluate && v.evaluate) {
        void v.evaluate(SILENCE_SCRIPT).catch(() => {});
      }
    };
    globalThis.addEventListener("beforeunload", silenceBeforeUnload);

    return () => {
      alive = false;
      globalThis.removeEventListener("beforeunload", silenceBeforeUnload);
      if (shieldTimer !== null) clearTimeout(shieldTimer);
      for (const off of offs) off();
      const closing = view;
      viewRef.current = null;
      if (closing) {
        void closing.setMuted?.(true).catch(() => {});
        void closing.setNowPlaying?.(null).catch(() => {});
        if (engine.capabilities.evaluate && closing.evaluate) {
          void Promise.race([
            closing.evaluate(SILENCE_SCRIPT).catch(() => {}),
            new Promise<void>((r) => setTimeout(r, 80)),
          ]).finally(() => void closing.close());
        } else {
          void closing.close();
        }
      }
    };
  }, [pwa?.id, pwa?.startUrl, engine]);

  // Occlude the native web view while the overflow menu is open so HTML renders above it.
  useEffect(() => {
    void viewRef.current?.setOccluded(menuAnchor !== null);
  }, [menuAnchor]);

  const copyCurrentUrl = useCallback(() => {
    const target = url || pwa?.startUrl || "";
    if (!target) return;
    void globalThis.navigator?.clipboard?.writeText(target).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }, () => {});
  }, [url, pwa?.startUrl]);

  const uninstall = useCallback(async () => {
    if (!pwa) return;
    setMenuAnchor(null);
    await clientRef.current!.uninstall(pwa.id);
    if (isDesktop()) {
      void closeWindow().catch(() => {});
    } else {
      setPwa(null);
    }
  }, [pwa]);

  if (loadingMeta) {
    return <div class="pwa-win-loading" data-testid="pwa-window-loading" />;
  }

  if (!pwa) {
    return (
      <div class="pwa-win-missing" data-testid="pwa-window-missing">
        <h2>App not found</h2>
        <p>This installed web app may have been uninstalled.</p>
      </div>
    );
  }

  const menuEntries: MenuEntry[] = [
    {
      kind: "item",
      id: "copy-url",
      label: copied ? "Copied URL" : "Copy Page URL",
      icon: <WebIcon name="page" size={12} />,
      run: () => {
        setMenuAnchor(null);
        copyCurrentUrl();
      },
    },
    {
      kind: "item",
      id: "home",
      label: `Go to ${pwa.name} Home`,
      icon: <WebIcon name="home" size={12} />,
      run: () => {
        setMenuAnchor(null);
        void viewRef.current?.navigate(pwa.startUrl).catch(() => {});
      },
    },
    ...(isDesktop()
      ? [
        {
          kind: "item" as const,
          id: "reveal",
          label: "Show in Qutty Apps Folder",
          icon: <WebIcon name="folder" size={12} />,
          run: () => {
            setMenuAnchor(null);
            void clientRef.current!.revealAppsFolder().catch(() => {});
          },
        },
      ]
      : []),
    { kind: "sep" },
    {
      kind: "item",
      id: "uninstall",
      label: `Uninstall ${pwa.name}…`,
      icon: <WebIcon name="close" size={12} />,
      run: () => void uninstall(),
    },
  ];

  const host = hostLabel(url || pwa.startUrl);

  return (
    <div
      class={`pwa-win${platform === "mac" ? " is-mac" : ""}`}
      data-testid="pwa-window"
      style={pwa.backgroundColor
        ? { background: pwa.backgroundColor }
        : undefined}
    >
      <header
        ref={barRef}
        class="pwa-win-bar"
        style={pwa.themeColor
          ? {
            background:
              `color-mix(in srgb, ${pwa.themeColor} 22%, var(--panel, #11161d))`,
          }
          : undefined}
      >
        <div class="pwa-win-nav">
          <button
            type="button"
            class="web-btn"
            aria-label="Back"
            disabled={!canBack}
            onClick={() => void viewRef.current?.back().catch(() => {})}
          >
            <WebIcon name="back" size={13} />
          </button>
          <button
            type="button"
            class="web-btn"
            aria-label="Forward"
            disabled={!canForward}
            onClick={() => void viewRef.current?.forward().catch(() => {})}
          >
            <WebIcon name="forward" size={13} />
          </button>
          <button
            type="button"
            class="web-btn"
            aria-label={load === "loading" ? "Stop" : "Reload"}
            onClick={() =>
              load === "loading"
                ? void viewRef.current?.stop().catch(() => {})
                : void viewRef.current?.reload().catch(() => {})}
          >
            <WebIcon name={load === "loading" ? "stop" : "reload"} size={13} />
          </button>
        </div>

        <div class="pwa-win-title">
          {pwa.iconDataUrl && (
            <img class="pwa-win-icon" src={pwa.iconDataUrl} alt="" />
          )}
          <span class="pwa-win-name">{title || pwa.name}</span>
          {host && <span class="pwa-win-host">{host}</span>}
        </div>

        <div class="pwa-win-actions">
          <button
            type="button"
            class="web-btn"
            aria-label="App options"
            data-testid="pwa-win-menu-btn"
            onClick={(e) => {
              const r = (e.currentTarget as HTMLElement)
                .getBoundingClientRect();
              setMenuAnchor({
                left: r.left,
                top: r.top,
                right: r.right,
                bottom: r.bottom,
              });
            }}
          >
            <WebIcon name="more" size={14} />
          </button>
        </div>
      </header>

      <div
        ref={hostRef}
        class="pwa-win-body web-frame"
        data-native-web={engine?.capabilities.drawsAboveHtml ? "1" : undefined}
      />

      {menuAnchor && (
        <PopupMenu
          at={menuAnchor}
          entries={menuEntries}
          label="App menu"
          onClose={() => setMenuAnchor(null)}
        />
      )}
    </div>
  );
}
