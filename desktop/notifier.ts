// The app's system notifications, shared by everything that posts one from the backend: the
// agents that wait on the user (desktop/agent-notify.ts) and the downloads that finish or fail
// (desktop/downloads.ts). One place keeps:
//
// - Frontmost: whether a Qutty window has the focus. Denext 4.22 has no app activate / deactivate
//   event for the backend, so each window's page reports its DOM focus and blur (the hub's
//   `windowActive`, sent by app/use-dock-badge.ts), which macOS sends when the app is activated
//   or deactivated. The app counts as frontmost while any window says so; a closed window says
//   nothing. Notifications are only posted while it is not.
// - Posting through Denext's backend `notify` (`host.notify`, the `notifications` capability): a
//   refusal (notifications denied, or none on this runtime) resolves `undefined` and is logged
//   once, so no caller has to care.
// - Clicks: Denext hands every click of the app's notifications to `onNotificationClick`; each
//   kind of notification registers the prefix of its tags and gets only its own.
//
// Kept on `globalThis` (as desktop/tray.ts's `trayMode` is), so the extensions share one even if
// the loader gave them two copies of this module.

import type {
  DesktopExtensionHost,
  DesktopNotificationClick,
  DesktopNotifyOptions,
} from "denext/desktop";

/** A posted notification. */
export interface NotificationHandle {
  close(): void;
}

/** Denext's backend `notify` (fakes in tests). */
export type PostNotification = (
  options: DesktopNotifyOptions,
) => Promise<NotificationHandle>;

/** A click, as far as the notifier reads it. */
export type NotificationClick = Pick<DesktopNotificationClick, "tag" | "data">;

export class SystemNotifier {
  #post: PostNotification | undefined;
  #listening = false;
  #windows = new Map<string, boolean>();
  #routes = new Map<string, (click: NotificationClick) => void>();
  #warned = false;

  /** Post through `post` (Denext's `host.notify`; every extension's posts the same app's). */
  install(post: PostNotification): void {
    this.#post = post;
  }

  /** Whether notifications can be posted (an extension installed `notify`). */
  get installed(): boolean {
    return this.#post !== undefined;
  }

  /** Take the app's notification clicks from `host` (once for the app; later calls are no-ops). */
  listen(host: Pick<DesktopExtensionHost, "onNotificationClick">): void {
    if (this.#listening) return;
    this.#listening = true;
    host.onNotificationClick((click) => void this.clicked(click));
  }

  /** Whether a Qutty window has the focus (the user is in the app). */
  get active(): boolean {
    for (const active of this.#windows.values()) if (active) return true;
    return false;
  }

  /** Window `id`'s page has the focus, or lost it. */
  windowActive(id: string, active: boolean): void {
    this.#windows.set(id, active);
  }

  /** Window `id` closed for good; whether it had reported. */
  windowClosed(id: string): boolean {
    return this.#windows.delete(id);
  }

  /** Post a notification: its handle, or `undefined` when it could not be posted. */
  async post(
    options: DesktopNotifyOptions,
  ): Promise<NotificationHandle | undefined> {
    const post = this.#post;
    if (!post) return undefined;
    try {
      return await post(options);
    } catch (e) {
      // Notifications denied, or none on this runtime: no notification, nothing else changes.
      if (!this.#warned) {
        this.#warned = true;
        console.warn(
          `notifications: not posted (${e instanceof Error ? e.message : e})`,
        );
      }
      return undefined;
    }
  }

  /** Clicks on notifications whose tag starts with `prefix` go to `fn`. Returns the removal. */
  onClick(prefix: string, fn: (click: NotificationClick) => void): () => void {
    this.#routes.set(prefix, fn);
    return () => {
      if (this.#routes.get(prefix) === fn) this.#routes.delete(prefix);
    };
  }

  /** A click on one of the app's notifications; whether one of the routes took it. */
  clicked(click: NotificationClick): boolean {
    for (const [prefix, fn] of this.#routes) {
      if (!click.tag.startsWith(prefix)) continue;
      try {
        fn(click);
      } catch (e) {
        console.error("notifications: a click handler failed", e);
      }
      return true;
    }
    return false;
  }
}

const KEY = Symbol.for("qutty.systemNotifier");

/** The app's notifier (see the module comment). */
export const systemNotifier: SystemNotifier =
  ((globalThis as Record<symbol, unknown>)[KEY] as
    | SystemNotifier
    | undefined) ??
    ((globalThis as Record<symbol, unknown>)[KEY] =
      new SystemNotifier()) as SystemNotifier;
