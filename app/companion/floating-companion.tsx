"use client";

// The floating companion (Settings → Companion → Floating): the page of its own window
// (`/companion`, opened by the app for whichever workspace window asks: desktop/companion-window.ts).
// The companion overlay fills the transparent window (app/companion/companion-overlay.tsx): its
// face, its bubble with agents' questions and `qutty-hook say` messages from every workspace,
// its chat box, the mic, Summarize and Stop buttons. The window lets clicks through outside them,
// drags with the companion, keeps where it was dropped, and takes the keyboard only for the chat
// box (app/companion/use-floating-window.ts).
//
// It is not a workspace: it joins none and has no tiles. Its settings are the workspace windows'
// (the page's storage, followed as they change); a mode other than Floating closes it. Its voice
// layer reads the answers aloud and runs its mic (dictation has no tile to type into here); the
// tile alerts stay with the workspace windows. Its look is the settings' too (Settings → Companion
// → Look), and "Reload looks" reaches it through the same storage
// (app/companion/use-companion-look.ts). The hot face and the reactions to finished jobs stay in
// the window too: they follow a window's own tiles. Thinking along while Coding agents work comes
// from the hub's tiles, which are app-wide, so it shows here as in the window. The quote of the day and encouragement
// are said here while it shows (app/companion/use-companion-ambient.ts), and in voice mode this
// window is the one that reads the bubble aloud; its speaker button turns voice mode on and off
// for every window (saved in the shared settings).
//
// The dock (`dock`, the `/companion/dock` route): the same page laid over a workspace window's
// companion where that is over a native web tile (desktop/companion-dock.ts, lib/companion/dock.ts).
// It draws the companion in the window's corner (the hub says which), at the edges of its own
// window, which the app sizes and places to the companion's place; it shows that window's bubbles
// and questions, and draws nothing (catching no click) while the hub says it is hidden: its window
// is not the one in use, or is minimized. The window closes it; it never closes itself.
// Its companion is dragged as in the window: past a few pixels a press is a drag (a shorter one
// still opens the chat), the dock's window follows the pointer, and the drop goes to the workspace
// window (the hub's `companionDockDrop`; app/companion/use-floating-window.ts), which snaps it to
// the nearest corner of its tile area and saves Settings → Companion → Corner; the hub then places
// the dock in that corner (and its card, bubble and buttons follow the corner it says), or the
// window takes the companion back where that corner is not over a web tile.
// Over a web page it draws a rounded glass card behind the companion, in its own colours (Settings
// → Companion → Glass card behind the companion over web pages; app/companion/use-dock-glass.ts),
// and its window is fitted to the card. A dock takes the skin's colours (and a skin may restyle
// the card, `companion-glass`); the floating window keeps the chosen theme.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "denext";
import { CompanionOverlay } from "./companion-overlay.tsx";
import { DOCK_HIDDEN, useFloatingWindow } from "./use-floating-window.ts";
import { useDockGlass } from "./use-dock-glass.ts";
import { useCompanionLevel } from "./use-companion-level.ts";
import { useSkins } from "../use-skins.ts";
import { effectiveTheme } from "../../lib/skins/skin.ts";
import { DEFAULT_SKIN } from "../../lib/skins/settings.ts";
import {
  applyCompanionGlass,
  companionGlass,
} from "../../lib/companion/glass.ts";
import type { CompanionDockState } from "../../lib/companion/dock.ts";
import { builtinLook } from "../../lib/companion/looks.ts";
import { useVoice } from "../use-voice.ts";
import { getPtyBackend, type PtyBackend } from "../../lib/pty-client.ts";
import { useWindowActive } from "../use-dock-badge.ts";
import {
  loadSettings,
  sanitizeSettings,
  type Settings,
  SETTINGS_STORAGE_KEY,
} from "../../lib/workspace/store.ts";
import { brainChoice, companionOn } from "../../lib/companion/settings.ts";
import {
  applyChromeTheme,
  resolveThemeId,
  themeById,
} from "../../lib/workspace/themes.ts";
import { useSystemDark } from "../use-system-dark.ts";
import {
  detectKeyPlatform,
  type KeyPlatform,
  pttAvailable,
  resolvePttKey,
  shortcutLabel,
} from "../../lib/workspace/keys.ts";

/** The workspace windows' settings, from the page's storage. */
function storedSettings(): Settings {
  return sanitizeSettings(loadSettings());
}

/**
 * Voice mode turned on or off from here: written into the shared settings, which the workspace
 * windows follow (a `storage` event), and returned for this window.
 */
function saveVoiceMode(on: boolean): Settings | null {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? "{}");
    raw.voice = { ...(raw.voice ?? {}), voiceMode: on };
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(raw));
    return storedSettings();
  } catch (e) {
    console.warn("companion: could not save voice mode", e);
    return null;
  }
}

function saveCompanionMinimized(minimized: boolean): Settings | null {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? "{}");
    raw.companion = { ...(raw.companion ?? {}), minimized };
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(raw));
    return storedSettings();
  } catch (e) {
    console.warn("companion: could not save minimized state", e);
    return null;
  }
}

/** The settings, followed as another window changes them. */
function useSharedSettings(): [Settings, (next: Settings) => void] {
  const [settings, setSettings] = useState<Settings>(storedSettings);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === SETTINGS_STORAGE_KEY) setSettings(storedSettings());
    };
    globalThis.addEventListener("storage", onStorage);
    return () => globalThis.removeEventListener("storage", onStorage);
  }, []);
  return [settings, setSettings];
}

/** Whether the user asked for less motion. */
function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
    setReduced(!!mq?.matches);
    const on = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq?.addEventListener?.("change", on);
    return () => mq?.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

/**
 * A dock's state, from the hub: asked as the page comes up (which tells the hub the dock is
 * ready), then followed. `null` outside a dock, and until the hub answers.
 */
function useDockState(
  backend: PtyBackend | null,
  dock: boolean,
): { state: CompanionDockState | null; shownSeq: number } {
  const [state, setState] = useState<CompanionDockState | null>(null);
  const [shownSeq, setShownSeq] = useState(0);
  useEffect(() => {
    if (!backend || !dock) return;
    let live = true;
    const apply = (s: CompanionDockState) => {
      if (!live) return;
      setState(s);
      if (s.shown) setShownSeq((n) => n + 1);
    };
    const off = backend.onCompanionDock(apply);
    backend.companionDockReady().then(
      (s) => s && apply(s),
      () => {},
    );
    return () => {
      live = false;
      off();
    };
  }, [backend, dock]);
  return { state, shownSeq };
}

export function FloatingCompanion(props: { dock?: boolean } = {}) {
  const dock = props.dock === true;
  const [backend, setBackend] = useState<PtyBackend | null>(null);
  const [platform, setPlatform] = useState<KeyPlatform>("other");
  const [settings, setSettings] = useSharedSettings();
  const reducedMotion = useReducedMotion();
  const rootRef = useRef<HTMLDivElement>(null);
  const glassRef = useRef<HTMLDivElement>(null);
  const { companion } = settings;

  useEffect(() => {
    setPlatform(detectKeyPlatform());
    setBackend(getPtyBackend());
  }, []);
  // Its window having the focus keeps Qutty frontmost for the agent notifications.
  useWindowActive(backend, false);

  // The theme's colours for the bubble and the chat box: a dock's are the skin's when it brings
  // some (its workspace window's), with the companion's tint for the glass (the built-in look's
  // own colour, else the theme's accent).
  const skins = useSkins(
    dock ? backend : null,
    dock ? settings.skin : DEFAULT_SKIN,
  );
  const systemDark = useSystemDark();
  const activeThemeId = resolveThemeId(settings, systemDark);
  const theme = useMemo(
    () =>
      dock
        ? effectiveTheme(
          themeById(activeThemeId),
          skins.active,
          settings.skin.colors,
        )
        : themeById(activeThemeId),
    [dock, activeThemeId, skins.active, settings.skin.colors],
  );
  const lookTint = builtinLook(companion.look)?.tint ?? null;
  useLayoutEffect(() => {
    applyChromeTheme(document.documentElement, theme);
    if (dock) {
      applyCompanionGlass(
        document.documentElement,
        companionGlass(theme, lookTint),
      );
    }
  }, [theme, dock, lookTint]);

  const win = useFloatingWindow(
    rootRef,
    backend,
    companion.floatAllSpaces,
    dock,
  );
  const { state: dockState, shownSeq } = useDockState(backend, dock);
  // One level higher while a workspace window is set Always on Top (app/companion/
  // use-companion-level.ts) — skipped for an OS-attached child dock, which inherits its parent's
  // stacking level natively without `alwaysOnTop`.
  useCompanionLevel(
    dock ? (dockState && !dockState.attached ? backend : null) : backend,
  );
  const hidden = dock && dockState?.shown !== true;
  const glass = useDockGlass({
    root: rootRef,
    backend,
    dock,
    state: dockState,
    shownSeq,
    enabled: companion.blurOverWeb,
    scheme: theme.scheme,
  });

  // The brain, as the workspace windows set it (the same settings; asking again is a no-op).
  const { engine, model } = brainChoice(companion);
  const brainOn = companion.brain && companionOn(companion.mode);
  useEffect(() => {
    if (!backend) return;
    backend.companionConfigure(brainOn, model, engine, companion.name).catch(
      (e) => console.warn("companion: could not configure its brain", e),
    );
  }, [backend, brainOn, model, engine, companion.name]);

  // Another mode was picked: this window goes (the workspace windows close it too). A dock is
  // its workspace window's to close.
  const floating = companion.mode === "floating";
  useEffect(() => {
    if (!backend || floating || dock) return;
    backend.companionWindow({ open: false }).catch(() => {});
  }, [backend, floating, dock]);
  // The quote of the day and encouragement: said here when this is where the companion is.
  const ambientHere = dock ? companion.mode === "window" : floating;

  const voice = useVoice({
    backend: backend ?? undefined,
    settings: settings.voice,
    platform,
    enabled: true,
    alerts: false,
    companionName: companion.name,
    deliverToFocused: () => "no-tile",
  });

  return (
    <div
      ref={rootRef}
      class="floating-companion"
      data-testid={dock ? "companion-dock" : "floating-companion"}
      data-dock={dock ? "true" : undefined}
      data-dock-fit={glass.fit ? "true" : undefined}
      data-dock-native={glass.native ? "true" : undefined}
      {...{ [DOCK_HIDDEN]: hidden ? "true" : undefined }}
    >
      {glass.glass && !hidden && (
        <div
          ref={glassRef}
          class="companion-glass"
          data-part="companion-glass"
          data-testid="companion-glass"
          data-companion-hit=""
          aria-hidden="true"
        />
      )}
      {backend && (
        <CompanionOverlay
          backend={backend}
          name={companion.name}
          corner={dock ? dockState?.corner ?? companion.corner : "bottom-left"}
          brain={companion.brain}
          lively={companion.lively}
          look={companion.look}
          reducedMotion={reducedMotion}
          floating
          lifeActive={dock ? !hidden : true}
          osPointer={dock ? (!hidden ? "app" : false) : "any"}
          mover={win.mover}
          dragHandle={glassRef}
          dragHandleKey={glass.glass && !hidden}
          takeKeyboard={win.takeKeyboard}
          onRefocus={() => {
            // Only when this window took the keyboard (its chat box): give it back.
            if (document.hasFocus()) {
              backend.companionRefocus().catch(() => {});
            }
          }}
          voice={voice}
          pttLabel={pttAvailable(
              resolvePttKey(settings.voice.pttKey, platform),
              platform,
            )
            ? shortcutLabel(
              resolvePttKey(settings.voice.pttKey, platform),
              platform,
            )
            : ""}
          reactions={{
            nightSleepy: companion.nightSleepy,
            nightFrom: companion.nightFrom,
            nightTo: companion.nightTo,
            bubble: companion.reactBubble,
          }}
          thinkAgents={companion.thinkAgents}
          {...(ambientHere
            ? {
              ambient: {
                quoteOfDay: companion.quoteOfDay,
                encourage: companion.encourage,
                every: companion.encourageEvery,
              },
            }
            : {})}
          speakBubbles={settings.voice.voiceMode}
          voiceMode={{
            on: settings.voice.voiceMode,
            toggle: () => {
              const next = saveVoiceMode(!settings.voice.voiceMode);
              if (next) setSettings(next);
            },
          }}
          onMinimize={() => {
            const next = saveCompanionMinimized(true);
            if (next) setSettings(next);
          }}
        />
      )}
    </div>
  );
}
