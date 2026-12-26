// The app icon's badge (the Dock on macOS): how many tiles have an agent waiting for the user,
// across every window (lib/hub/badge.ts says what counts). Each window's page follows the hub's
// app-wide `tiles` event and sets the badge whenever its count changes; every page gets the same
// snapshot and the same synced settings, so they all set the same number. Settings → Agents →
// "Badge the app icon with waiting agents" off clears it. The backend skips a runtime with no
// badge (`appCapabilities().badge`), and the browser demo has none. With no window open the
// backend keeps the badge itself (desktop/agent-notify.ts).
//
// It also tells the hub what the user has seen: while this window has the focus, its focused
// tile's finished turn (`attention`) is cleared in the hub (`hubSeen`), as soon as it is set or
// when the tile or the window gets the focus. The flag lives in the hub, so every window agrees.
//
// And it feeds the system notifications for waiting agents, which the backend posts
// (desktop/agent-notify.ts): whether this window has the focus (`hubWindowActive`: Qutty is
// frontmost while any window has it), Settings → Agents (`hubNotifySettings`), and the first use
// of the notification permission: once an agent runs and notifications are on, macOS is asked
// (a prompt only when it never was).

import { useEffect, useRef, useState } from "denext";
import type { TileInfo } from "../lib/hub/protocol.ts";
import { badgeCount } from "../lib/hub/badge.ts";
import type { TerminalManager } from "../lib/terminal-manager.ts";
import type { PtyBackend } from "../lib/pty-client.ts";

/** Whether this window has the focus now. */
function windowFocused(): boolean {
  return typeof document !== "undefined" && document.hasFocus();
}

/** Settings → Agents → Waiting agents. */
export interface WaitingAgentSettings {
  /** "Badge the app icon with waiting agents". */
  badge: boolean;
  /** "Notify when an agent needs you". */
  notify: boolean;
  /** "Bounce the Dock icon for permission prompts". */
  bounce: boolean;
}

/**
 * Whether this window has the focus, told to the backend as it changes (`hubWindowActive`): Qutty
 * is frontmost while one of its windows has it, and no notification is posted then. `badge`: this
 * page sets the app icon's badge (a workspace window; the floating companion's does not).
 */
export function useWindowActive(
  backend: Pick<PtyBackend, "hubWindowActive"> | null,
  badge: boolean,
): boolean {
  const [active, setActive] = useState(windowFocused);
  useEffect(() => {
    const sync = () => setActive(windowFocused());
    sync();
    globalThis.addEventListener("focus", sync);
    globalThis.addEventListener("blur", sync);
    return () => {
      globalThis.removeEventListener("focus", sync);
      globalThis.removeEventListener("blur", sync);
    };
  }, []);
  useEffect(() => {
    if (!backend) return;
    void backend.hubWindowActive(active, badge).catch(() => {});
  }, [backend, active, badge]);
  return active;
}

export interface AgentAlertEvent {
  tileId: string;
  agent: string;
  title: string;
  kind: "done" | "needsYou";
}

export function useDockBadge(
  manager: TerminalManager | null,
  settings: WaitingAgentSettings,
  /** The hub tile of this window's focused tile (`undefined`: none, or no agent hub). */
  focused: TileInfo | undefined,
  onAlert?: (alert: AgentAlertEvent) => void,
): void {
  const active = useWindowActive(manager?.backend ?? null, true);

  // The user is looking at the focused tile: its finished turn has been seen.
  const seenId = active && focused?.attention ? focused.id : null;
  useEffect(() => {
    if (!manager || seenId === null) return;
    void manager.backend.hubSeen(seenId).catch(() => {});
  }, [manager, seenId]);

  // `null` until the hub has said: a new window must not clear the others' badge while it loads.
  const [tiles, setTiles] = useState<readonly TileInfo[] | null>(null);

  useEffect(() => {
    if (!manager) return;
    let live = true;
    let heard = false;
    const off = manager.backend.onHubTiles((snapshot) => {
      heard = true;
      setTiles(snapshot.tiles);
    });
    // The snapshot only fills in what no event has told us yet (an event is newer).
    manager.backend.hubSnapshot().then(
      (snapshot) => {
        if (live && !heard) setTiles(snapshot.tiles);
      },
      () => {},
    );
    return () => {
      live = false;
      off();
    };
  }, [manager]);

  const count = tiles === null ? null : badgeCount(tiles, settings.badge);
  const onAlertRef = useRef(onAlert);
  onAlertRef.current = onAlert;
  const prevStateRef = useRef<Map<string, "idle" | "done" | "needsYou"> | null>(
    null,
  );
  useEffect(() => {
    if (tiles === null) return;
    const next = new Map<string, "idle" | "done" | "needsYou">();
    for (const t of tiles) {
      if (t.kind === "web" || (!t.harness && !t.oscStatus)) continue;
      const state: "idle" | "done" | "needsYou" = t.status === "waiting"
        ? "needsYou"
        : t.attention === true
        ? "done"
        : "idle";
      next.set(t.id, state);
      const prev = prevStateRef.current?.get(t.id);
      if (prevStateRef.current !== null && state !== "idle" && prev !== state) {
        onAlertRef.current?.({
          tileId: t.id,
          agent: t.harness ?? "osc",
          title: t.label || t.name || t.harness || "terminal",
          kind: state,
        });
      }
    }
    prevStateRef.current = next;
  }, [tiles]);
  // Set once the tiles are known (a reload puts the current count back), then on each change.
  useEffect(() => {
    if (!manager || count === null) return;
    void manager.backend.setAppBadge(count).catch(() => {});
  }, [manager, count]);

  // The backend's notifications follow Settings → Agents (every window sends the same).
  const { badge, notify, bounce } = settings;
  useEffect(() => {
    if (!manager) return;
    void manager.backend.hubNotifySettings({ badge, notify, bounce }).catch(
      () => {},
    );
  }, [manager, badge, notify, bounce]);

  // The first use: an agent runs and notifications are on. macOS prompts only when it never asked
  // (Denext shares one prompt between the windows); a refusal is left be (Settings shows a hint).
  const agentRuns =
    tiles?.some((t) => t.kind !== "web" && (t.harness || t.oscStatus)) ?? false;
  const asked = useRef(false);
  useEffect(() => {
    if (!manager || !notify || !agentRuns || asked.current) return;
    asked.current = true;
    void manager.backend.notifyPermission(false).then((state) =>
      state === "prompt" ? manager.backend.notifyPermission(true) : state
    ).catch(() => {});
  }, [manager, notify, agentRuns]);
}
