// System notifications for agents that wait on the user while Qutty is in the background, posted
// by the app's process (the hub extension, desktop/hub.ts) through Denext's backend `notify`
// (`host.notify`, the `notifications` capability). The decision and the text are pure
// (lib/hub/notify.ts); this is the glue: the hub's tiles in, notifications out, clicks back.
//
// - Which tiles: every tile the app icon's badge counts (lib/hub/badge.ts), terminal agents and
//   Coding tiles alike (a Coding tile runs Claude Code or Codex headless behind Qutty's own chat
//   view). The hub's snapshot is app-wide, so there is one notification per waiting tile however
//   many windows are open, and none are needed for them to work: with every window closed (tray
//   mode) the hub still runs and still posts.
// - Frontmost, posting and clicks are the app's shared notifier's (desktop/notifier.ts), which the
//   download notifications (desktop/downloads.ts) use too: each window's page reports whether it
//   has the focus (`windowActive`), the app counts as frontmost while any window says so, and
//   notifications are only posted while it is not. Clicks on tags starting `qutty-wait-` come
//   here.
// - Settings → Agents (`notifySettings`, sent by every page): notify (default on), bounce the Dock
//   icon for permission prompts (default off), and the badge setting.
// - A click activates Qutty, brings the tile's workspace window forward (or reopens it), focuses
//   the tile (the hub's `focus` control command, sent to that window) and clears its finished turn
//   (the badge's `seen`).
// - The badge: each window's page sets it while one is open (app/use-dock-badge.ts). With no
//   workspace window open the backend sets it itself (`Deno.dock`'s badge, as Denext's `app`
//   capability does), so it no longer goes stale in tray mode.

import type {
  DesktopNotificationClick,
  DesktopNotifyOptions,
} from "denext/desktop";
import { SystemNotifier, systemNotifier } from "./notifier.ts";
import type { TileInfo } from "../lib/hub/protocol.ts";
import { waitingCount } from "../lib/hub/badge.ts";
import {
  DEFAULT_NOTIFY_SETTINGS,
  type NotifySettings,
  sanitizeNotifySettings,
  tileOfTag,
  type WaitDetail,
  waitKind,
  WaitNotifications,
} from "../lib/hub/notify.ts";
import type { AgentPushAlert } from "../lib/remote/push-alerts.ts";

/** What the notifier needs from the app (desktop/hub.ts; fakes in tests). */
export interface AgentNotifierDeps {
  /** Post an OS notification (Denext's backend `notify`). */
  notify(options: DesktopNotifyOptions): Promise<{ close(): void }>;
  /** Why tile `id` waits, as the hub recorded it. */
  detail(id: string): WaitDetail | undefined;
  /** Bounce the Dock icon once (absent: the runtime cannot). */
  bounce?(): void;
  /** Set the app icon's badge, 0 for none (absent: the runtime has none). */
  setBadge?(count: number): void;
  /** Bring tile `id`'s window forward (reopening it) and give the tile the focus. */
  show(id: string): void;
  /** The user saw tile `id` (its finished turn stops counting). */
  seen(id: string): void;
}

/** The prefix of the waiting agents' notification tags (lib/hub/notify.ts `notificationTag`). */
const WAIT_TAG_PREFIX = "qutty-wait-";

export class AgentNotifier {
  #deps: AgentNotifierDeps | undefined;
  #system: SystemNotifier;
  #settings: NotifySettings = { ...DEFAULT_NOTIFY_SETTINGS };
  #waits = new WaitNotifications();
  #tiles: readonly TileInfo[] = [];
  /** The windows that reported their focus: whether each one's page sets the badge. */
  #windows = new Map<string, boolean>();
  /** The notifications up, by tile id. */
  #shown = new Map<string, Promise<{ close(): void } | undefined>>();
  /** The badge the backend set last (`undefined`: a page has it). */
  #badge: number | undefined;
  /** Mobile push alert listeners for `blocked` / `done` agent transitions. */
  #pushListeners = new Set<(alert: AgentPushAlert) => void | Promise<void>>();

  /** `system`: the app's shared notifier (a private one in tests). */
  constructor(system: SystemNotifier = new SystemNotifier()) {
    this.#system = system;
    system.onClick(WAIT_TAG_PREFIX, (click) => this.clicked(click));
  }

  /** Subscribe a mobile push alert dispatcher to `blocked` / `done` agent transitions. */
  onPushAlert(
    listener: (alert: AgentPushAlert) => void | Promise<void>,
  ): () => void {
    this.#pushListeners.add(listener);
    return () => this.#pushListeners.delete(listener);
  }

  /** Start posting through `deps` (the hub started). */
  install(deps: AgentNotifierDeps): void {
    this.#deps = deps;
    this.#system.install(deps.notify);
  }

  /** Whether a Qutty window has the focus (the shared notifier's frontmost signal). */
  get active(): boolean {
    return this.#system.active;
  }

  /** The settings now. */
  get settings(): NotifySettings {
    return { ...this.#settings };
  }

  /** Settings → Agents, from a page (untrusted). */
  setSettings(raw: unknown): void {
    this.#settings = sanitizeNotifySettings(raw, this.#settings);
    this.#apply();
    this.#syncBadge();
  }

  /** Window `id`'s page has the focus or lost it; `badge`: it sets the app icon's badge. */
  windowActive(id: string, active: boolean, badge: boolean): void {
    const had = this.#badgeWindows();
    this.#system.windowActive(id, active);
    this.#windows.set(id, badge);
    if (!had && badge) this.#badge = undefined;
  }

  /** Window `id` closed for good. */
  windowClosed(id: string): void {
    this.#system.windowClosed(id);
    if (!this.#windows.delete(id)) return;
    this.#syncBadge();
  }

  /** The hub's tiles changed (every tile of the app). */
  tiles(tiles: readonly TileInfo[]): void {
    this.#tiles = tiles;
    this.#apply();
    this.#syncBadge();
  }

  /** A click on one of the app's notifications: ours bring their tile up. */
  clicked(click: Pick<DesktopNotificationClick, "tag" | "data">): void {
    const fromData = (click.data as { tile?: unknown } | null)?.tile;
    const id = typeof fromData === "string" ? fromData : tileOfTag(click.tag);
    if (id === undefined || tileOfTag(click.tag) !== id) return;
    this.#waits.dropped(id);
    this.#shown.delete(id);
    const deps = this.#deps;
    if (!deps) return;
    try {
      deps.seen(id);
      deps.show(id);
    } catch (e) {
      console.error(`notifications: could not show tile ${id}`, e);
    }
  }

  #badgeWindows(): boolean {
    for (const badge of this.#windows.values()) if (badge) return true;
    return false;
  }

  #apply(): void {
    const deps = this.#deps;
    if (!deps) return;
    const plan = this.#waits.update(this.#tiles, {
      active: this.active,
      enabled: this.#settings.notify,
      detail: (id) => deps.detail(id),
    });
    for (const id of plan.close) this.#close(id);
    for (const p of plan.post) {
      const posted = this.#system.post({
        title: p.title,
        body: p.body,
        tag: p.tag,
        data: { tile: p.tileId },
      }).then((n) => {
        // Not posted (denied, or none on this runtime): nothing else changes.
        if (!n) this.#waits.dropped(p.tileId);
        return n;
      });
      this.#shown.set(p.tileId, posted);
      if (p.permission && this.#settings.bounce) {
        try {
          deps.bounce?.();
        } catch { /* no Dock */ }
      }
      if (this.#pushListeners.size > 0) {
        const tile = this.#tiles.find((t) => t.id === p.tileId);
        const kind = tile ? waitKind(tile) : null;
        const transition = p.permission || kind === "waiting"
          ? "blocked"
          : "done";
        const alert: AgentPushAlert = {
          id: `push-${Date.now().toString(36)}-${p.tileId}`,
          tileId: p.tileId,
          title: p.title,
          body: p.body,
          transition,
          permission: p.permission,
          at: Date.now(),
        };
        for (const listener of [...this.#pushListeners]) {
          try {
            void Promise.resolve(listener(alert)).catch(() => {});
          } catch { /* isolate push errors */ }
        }
      }
    }
  }

  #close(id: string): void {
    const shown = this.#shown.get(id);
    this.#shown.delete(id);
    void shown?.then((n) => {
      try {
        n?.close();
      } catch { /* gone already */ }
    });
  }

  /** With no workspace window open, the backend keeps the app icon's badge. */
  #syncBadge(): void {
    const set = this.#deps?.setBadge;
    if (!set || this.#badgeWindows()) return;
    const count = this.#settings.badge ? waitingCount(this.#tiles) : 0;
    if (count === this.#badge) return;
    this.#badge = count;
    try {
      set(count);
    } catch (e) {
      console.error("notifications: could not set the badge", e);
    }
  }
}

const KEY = Symbol.for("qutty.agentNotifier");

/**
 * The app's agent notifier, on the shared {@linkcode systemNotifier}, shared by the hub
 * extension's start and its methods. Kept on `globalThis`, as desktop/tray.ts's `trayMode` is, in
 * case the loader gave the extensions two copies.
 */
export const agentNotifier: AgentNotifier =
  ((globalThis as Record<symbol, unknown>)[KEY] as AgentNotifier | undefined) ??
    ((globalThis as Record<symbol, unknown>)[KEY] = new AgentNotifier(
      systemNotifier,
    )) as AgentNotifier;

/** `Deno.dock`, as far as the notifier uses it (feature-detected: absent off macOS). */
interface DockLike {
  setBadge?(text: string): void;
  bounce?(critical: boolean): void;
}

/** The runtime's `Deno.dock` (the one Denext's `app` capability drives), or `undefined`. */
export function runtimeDock(): DockLike | undefined {
  const dock = (Deno as unknown as { dock?: unknown }).dock;
  return typeof dock === "object" && dock !== null
    ? dock as DockLike
    : undefined;
}
