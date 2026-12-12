// Settings → Agents → Waiting agents: the system notifications the backend posts when an agent
// starts waiting on the user while Qutty is in the background (desktop/agent-notify.ts), the
// attention call for permission prompts (the Dock bounce on macOS, the taskbar flash on Windows,
// the window's urgency hint on Linux: lib/os-labels.ts `attentionLabel`), and a hint when the OS
// refused notifications. Turning notifications on asks the OS when it never was asked (macOS
// prompts once).

import { useEffect, useState } from "denext";
import type { NotifyPermission, PtyBackend } from "../lib/pty-client.ts";
import { attentionLabel } from "../lib/os-labels.ts";
import type { KeyPlatform } from "../lib/workspace/keys.ts";
import {
  type AgentNotifyPrefs,
  NOTIFY_AGENTS,
  NOTIFY_DELIVERIES,
  NOTIFY_SOUNDS,
  type NotifyDelivery,
  type NotifySound,
  playNotifySound,
} from "../lib/hub/notify-prefs.ts";

export function AgentNotifySettings(props: {
  backend: PtyBackend;
  notify: boolean;
  bounce: boolean;
  prefs: AgentNotifyPrefs;
  onNotify(on: boolean): void;
  onBounce(on: boolean): void;
  onPrefs(patch: Partial<AgentNotifyPrefs>): void;
  /** The OS's words ("Bounce the Dock icon", "Flash the taskbar button"). */
  platform: KeyPlatform;
}) {
  const { backend, notify, prefs } = props;
  const [permission, setPermission] = useState<NotifyPermission | null>(null);
  useEffect(() => {
    let live = true;
    // Turned on: ask once if the OS never was; otherwise only read where it stands.
    void backend.notifyPermission(false).then(
      (state) =>
        notify && state === "prompt" ? backend.notifyPermission(true) : state,
    ).then((state) => {
      if (live) setPermission(state);
    }, () => {});
    return () => {
      live = false;
    };
  }, [backend, notify]);

  const setPerAgent = (
    agentId: string,
    field: "done" | "needsYou",
    sound: NotifySound,
  ) => {
    const cur = prefs.perAgent[agentId] ?? {
      done: prefs.defaultDone,
      needsYou: prefs.defaultNeedsYou,
    };
    props.onPrefs({
      perAgent: {
        ...prefs.perAgent,
        [agentId]: { ...cur, [field]: sound },
      },
    });
  };

  return (
    <>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-notify-agents"
          checked={props.notify}
          onChange={(e) =>
            props.onNotify((e.target as HTMLInputElement).checked)}
        />
        <span class="field-label">Notify when an agent needs you</span>
      </label>
      <span class="field-hint">
        While Qutty is in the background (or in-app with toasts), get alerted
        when an agent needs permission, asks a question, or finishes a turn.
      </span>
      {notify && permission === "denied" &&
        (prefs.delivery === "system" || prefs.delivery === "both") && (
        <span class="field-hint" data-testid="notify-permission-hint">
          Notifications are turned off for Qutty in the system settings (on
          macOS: System Settings → Notifications → Qutty). Turn them on there to
          get these.
        </span>
      )}
      <label class="field">
        <span class="field-label">Delivery</span>
        <select
          class="settings-select"
          data-testid="setting-notify-delivery"
          disabled={!props.notify}
          value={prefs.delivery}
          onChange={(e) =>
            props.onPrefs({
              delivery: (e.currentTarget as HTMLSelectElement)
                .value as NotifyDelivery,
            })}
        >
          {NOTIFY_DELIVERIES.map((d) => (
            <option key={d.id} value={d.id}>{d.label}</option>
          ))}
        </select>
      </label>
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-bounce-permission"
          checked={props.bounce}
          disabled={!props.notify || prefs.delivery === "off"}
          onChange={(e) =>
            props.onBounce((e.target as HTMLInputElement).checked)}
        />
        <span class="field-label">
          {attentionLabel(props.platform)} for permission prompts
        </span>
      </label>
      <div class="notify-sounds" data-testid="notify-sounds">
        <span class="field-label">Default sounds</span>
        <div class="notify-sound-row">
          <span>Done</span>
          <select
            class="settings-select"
            data-testid="setting-sound-done"
            disabled={!props.notify || prefs.delivery === "off"}
            value={prefs.defaultDone}
            onChange={(e) => {
              const s = (e.currentTarget as HTMLSelectElement)
                .value as NotifySound;
              props.onPrefs({ defaultDone: s });
              playNotifySound(s);
            }}
          >
            {NOTIFY_SOUNDS.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
          </select>
          <span>Needs you</span>
          <select
            class="settings-select"
            data-testid="setting-sound-needs"
            disabled={!props.notify || prefs.delivery === "off"}
            value={prefs.defaultNeedsYou}
            onChange={(e) => {
              const s = (e.currentTarget as HTMLSelectElement)
                .value as NotifySound;
              props.onPrefs({ defaultNeedsYou: s });
              playNotifySound(s);
            }}
          >
            {NOTIFY_SOUNDS.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
          </select>
        </div>
        <span class="field-label">Per-agent sounds</span>
        <div class="notify-agent-grid">
          {NOTIFY_AGENTS.map((a) => {
            const prof = prefs.perAgent[a.id];
            const done = prof?.done ?? prefs.defaultDone;
            const needs = prof?.needsYou ?? prefs.defaultNeedsYou;
            return (
              <div class="notify-sound-row" key={a.id} data-agent={a.id}>
                <span class="notify-agent-name">{a.label}</span>
                <select
                  class="settings-select"
                  aria-label={`${a.label} done sound`}
                  disabled={!props.notify || prefs.delivery === "off"}
                  value={done}
                  onChange={(e) => {
                    const s = (e.currentTarget as HTMLSelectElement)
                      .value as NotifySound;
                    setPerAgent(a.id, "done", s);
                    playNotifySound(s);
                  }}
                >
                  {NOTIFY_SOUNDS.map((s) => (
                    <option key={s.id} value={s.id}>{s.label}</option>
                  ))}
                </select>
                <select
                  class="settings-select"
                  aria-label={`${a.label} needs you sound`}
                  disabled={!props.notify || prefs.delivery === "off"}
                  value={needs}
                  onChange={(e) => {
                    const s = (e.currentTarget as HTMLSelectElement)
                      .value as NotifySound;
                    setPerAgent(a.id, "needsYou", s);
                    playNotifySound(s);
                  }}
                >
                  {NOTIFY_SOUNDS.map((s) => (
                    <option key={s.id} value={s.id}>{s.label}</option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
