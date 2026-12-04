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

export function AgentNotifySettings(props: {
  backend: PtyBackend;
  notify: boolean;
  bounce: boolean;
  onNotify(on: boolean): void;
  onBounce(on: boolean): void;
  /** The OS's words ("Bounce the Dock icon", "Flash the taskbar button"). */
  platform: KeyPlatform;
}) {
  const { backend, notify } = props;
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
        While Qutty is in the background, a notification says which agent waits
        and why: a permission prompt, a question, or a finished turn. One per
        wait; it goes away once the agent moves on or you look at the tile, and
        clicking it brings the tile up. Coding tiles and agents in terminals
        both count, in every window, and with every window closed.
      </span>
      {notify && permission === "denied" && (
        <span class="field-hint" data-testid="notify-permission-hint">
          Notifications are turned off for Qutty in the system settings (on
          macOS: System Settings → Notifications → Qutty). Turn them on there to
          get these.
        </span>
      )}
      <label class="field field-check">
        <input
          type="checkbox"
          data-testid="setting-bounce-permission"
          checked={props.bounce}
          disabled={!props.notify}
          onChange={(e) =>
            props.onBounce((e.target as HTMLInputElement).checked)}
        />
        <span class="field-label">
          {attentionLabel(props.platform)} for permission prompts
        </span>
      </label>
    </>
  );
}
