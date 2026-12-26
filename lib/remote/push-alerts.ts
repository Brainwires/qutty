/**
 * Qutty Remote Phase 2: Mobile Push Alert Bridge (`blocked` / `done` transitions).
 *
 * Bridges agent state transitions into per-device push notifications across:
 * - Web Push / Service Worker Notifications API
 * - Self-hosted `ntfy.sh` / webhook endpoints (with strict URL validation)
 * - Native Capacitor Push Notification hook interface (APNs / FCM)
 * - Live E2EE Relay / DataChannel `rpc-event` push callbacks
 *
 * Pure and client-safe.
 *
 * @module
 */

import { isValidRemoteHostUrl } from "./protocol.ts";

export type AgentPushTransition = "blocked" | "done";

export interface AgentPushAlert {
  id: string;
  tileId: string;
  title: string;
  body: string;
  transition: AgentPushTransition;
  permission: boolean;
  machineName?: string;
  at: number;
}

export interface PushDeviceSubscription {
  deviceId: string;
  deviceName: string;
  enabled: boolean;
  notifyOnBlocked: boolean;
  notifyOnDone: boolean;
  /** Optional Web Push endpoint (Service Worker `PushSubscription.endpoint`). */
  webPushEndpoint?: string;
  webPushKeys?: { p256dh: string; auth: string };
  /** Optional `ntfy.sh` or private LAN/Tailscale webhook URL. */
  ntfyUrl?: string;
  /** Optional Capacitor native APNs / FCM device push token. */
  capacitorToken?: string;
  platform?: "ios" | "android" | "web";
  updatedAt: number;
}

export interface PushDispatchResult {
  deviceId: string;
  channel: "ntfy" | "web-push" | "capacitor" | "relay";
  ok: boolean;
  error?: string;
}

export interface CapacitorPushHook {
  send(
    subscription: PushDeviceSubscription,
    alert: AgentPushAlert,
  ): Promise<{ ok: boolean; error?: string }>;
}

export interface MobilePushDispatcherOptions {
  fetchImpl?: typeof fetch;
  allowLanHttp?: boolean;
  capacitorHook?: CapacitorPushHook;
  onRelayBroadcast?: (alert: AgentPushAlert) => Promise<void> | void;
  defaultNtfyUrl?: () => string | undefined;
}

function isValidPushWebhookUrl(
  rawUrl: string,
  allowLanHttp = true,
): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  return isValidRemoteHostUrl(trimmed, allowLanHttp);
}

/**
 * Per-device mobile push alert dispatcher for agent `blocked` / `done` transitions.
 */
export class MobilePushDispatcher {
  #subscriptions = new Map<string, PushDeviceSubscription>();
  readonly #opts: MobilePushDispatcherOptions;

  constructor(opts: MobilePushDispatcherOptions = {}) {
    this.#opts = opts;
  }

  upsertSubscription(
    sub: Omit<PushDeviceSubscription, "updatedAt"> & { updatedAt?: number },
  ): PushDeviceSubscription {
    const record: PushDeviceSubscription = {
      ...sub,
      deviceId: sub.deviceId.trim().slice(0, 128),
      deviceName: sub.deviceName.trim().slice(0, 64) || "Mobile Device",
      ...(sub.webPushEndpoint?.trim()
        ? { webPushEndpoint: sub.webPushEndpoint.trim().slice(0, 1024) }
        : {}),
      ...(sub.ntfyUrl?.trim()
        ? { ntfyUrl: sub.ntfyUrl.trim().slice(0, 512) }
        : {}),
      ...(sub.capacitorToken?.trim()
        ? { capacitorToken: sub.capacitorToken.trim().slice(0, 512) }
        : {}),
      updatedAt: sub.updatedAt ?? Date.now(),
    };
    this.#subscriptions.set(record.deviceId, record);
    return record;
  }

  removeSubscription(deviceId: string): boolean {
    return this.#subscriptions.delete(deviceId);
  }

  getSubscription(deviceId: string): PushDeviceSubscription | undefined {
    return this.#subscriptions.get(deviceId);
  }

  listSubscriptions(): PushDeviceSubscription[] {
    return [...this.#subscriptions.values()];
  }

  async dispatch(alert: AgentPushAlert): Promise<PushDispatchResult[]> {
    const results: PushDispatchResult[] = [];
    const doFetch = this.#opts.fetchImpl ?? fetch;
    const allowLanHttp = this.#opts.allowLanHttp ?? true;

    if (this.#opts.onRelayBroadcast) {
      try {
        await this.#opts.onRelayBroadcast(alert);
        results.push({ deviceId: "*", channel: "relay", ok: true });
      } catch (e) {
        results.push({
          deviceId: "*",
          channel: "relay",
          ok: false,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }

    const ntfyTargetsSent = new Set<string>();

    for (const sub of this.#subscriptions.values()) {
      if (!sub.enabled) continue;
      if (alert.transition === "blocked" && !sub.notifyOnBlocked) continue;
      if (alert.transition === "done" && !sub.notifyOnDone) continue;

      if (sub.ntfyUrl && isValidPushWebhookUrl(sub.ntfyUrl, allowLanHttp)) {
        ntfyTargetsSent.add(sub.ntfyUrl);
        results.push(
          await this.#sendNtfy(doFetch, sub.deviceId, sub.ntfyUrl, alert),
        );
      }

      if (
        sub.webPushEndpoint &&
        isValidPushWebhookUrl(sub.webPushEndpoint, false)
      ) {
        results.push(
          await this.#sendWebPush(doFetch, sub, alert),
        );
      }

      if (sub.capacitorToken && this.#opts.capacitorHook) {
        try {
          const capRes = await this.#opts.capacitorHook.send(sub, alert);
          results.push({
            deviceId: sub.deviceId,
            channel: "capacitor",
            ok: capRes.ok,
            ...(capRes.error ? { error: capRes.error } : {}),
          });
        } catch (e) {
          results.push({
            deviceId: sub.deviceId,
            channel: "capacitor",
            ok: false,
            error: e instanceof Error ? e.message : String(e),
          });
        }
      }
    }

    // Host-level default ntfy webhook fallback (if configured and not already sent).
    const defaultNtfy = this.#opts.defaultNtfyUrl?.()?.trim();
    if (
      defaultNtfy && !ntfyTargetsSent.has(defaultNtfy) &&
      isValidPushWebhookUrl(defaultNtfy, allowLanHttp)
    ) {
      results.push(
        await this.#sendNtfy(doFetch, "host-default", defaultNtfy, alert),
      );
    }

    return results;
  }

  async #sendNtfy(
    doFetch: typeof fetch,
    deviceId: string,
    url: string,
    alert: AgentPushAlert,
  ): Promise<PushDispatchResult> {
    try {
      const res = await doFetch(url, {
        method: "POST",
        headers: {
          "Title": alert.title,
          "Priority": alert.transition === "blocked" ? "4" : "3",
          "Tags": alert.transition === "blocked"
            ? (alert.permission ? "warning,lock" : "bell")
            : "white_check_mark",
          "X-Qutty-Tile": alert.tileId,
          "X-Qutty-Transition": alert.transition,
        },
        body: alert.body,
        signal: AbortSignal.timeout(8_000),
      });
      return {
        deviceId,
        channel: "ntfy",
        ok: res.ok,
        ...(res.ok ? {} : { error: `HTTP ${res.status}` }),
      };
    } catch (e) {
      return {
        deviceId,
        channel: "ntfy",
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  async #sendWebPush(
    doFetch: typeof fetch,
    sub: PushDeviceSubscription,
    alert: AgentPushAlert,
  ): Promise<PushDispatchResult> {
    try {
      const res = await doFetch(sub.webPushEndpoint!, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "TTL": "300",
        },
        body: JSON.stringify({
          type: "qutty-agent-alert",
          alert,
          ...(sub.webPushKeys ? { keys: sub.webPushKeys } : {}),
        }),
        signal: AbortSignal.timeout(8_000),
      });
      return {
        deviceId: sub.deviceId,
        channel: "web-push",
        ok: res.ok,
        ...(res.ok ? {} : { error: `HTTP ${res.status}` }),
      };
    } catch (e) {
      return {
        deviceId: sub.deviceId,
        channel: "web-push",
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }
}

/**
 * Display a browser / PWA Service Worker notification when an encrypted `rpc-event`
 * push alert arrives on the mobile client.
 */
export async function showLocalWebNotification(
  alert: Pick<AgentPushAlert, "title" | "body" | "tileId" | "transition">,
): Promise<boolean> {
  try {
    const sw = globalThis.navigator?.serviceWorker;
    if (sw && typeof sw.getRegistration === "function") {
      const reg = await sw.getRegistration();
      if (reg && typeof reg.showNotification === "function") {
        await reg.showNotification(alert.title, {
          body: alert.body,
          tag: `qutty-remote-${alert.tileId}`,
          data: { tileId: alert.tileId, transition: alert.transition },
        });
        return true;
      }
    }
    const Notif = (globalThis as unknown as {
      Notification?: {
        permission: string;
        new (
          title: string,
          opts?: { body?: string; tag?: string },
        ): unknown;
      };
    }).Notification;
    if (Notif && Notif.permission === "granted") {
      new Notif(alert.title, {
        body: alert.body,
        tag: `qutty-remote-${alert.tileId}`,
      });
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
