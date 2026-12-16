// Browser Wave 4: Pure state helpers for browser extension badges and permission prompts.

import type { WebExtensionEvent, WebExtensionInfo } from "./engine.ts";

export interface ExtensionActionBadge {
  extensionId: string;
  enabled: boolean;
  badgeText?: string;
  title?: string;
}

export interface ExtensionPermissionPrompt {
  requestId: number;
  partition: string;
  extensionId: string;
  permissions: string[];
  origins: string[];
}

export interface ExtensionOverlayState {
  badges: Record<string, ExtensionActionBadge>;
  prompts: ExtensionPermissionPrompt[];
}

export const EMPTY_EXTENSION_OVERLAY: ExtensionOverlayState = {
  badges: {},
  prompts: [],
};

/** Fold a runtime `extension-event` into a web tile's extension overlay state. */
export function applyExtensionEvent(
  state: ExtensionOverlayState,
  ev: WebExtensionEvent,
): ExtensionOverlayState {
  if (ev.kind === "action-updated") {
    return {
      ...state,
      badges: {
        ...state.badges,
        [ev.extensionId]: {
          extensionId: ev.extensionId,
          enabled: ev.enabled,
          ...(ev.badgeText !== undefined ? { badgeText: ev.badgeText } : {}),
          ...(ev.title !== undefined ? { title: ev.title } : {}),
        },
      },
    };
  }
  if (state.prompts.some((p) => p.requestId === ev.requestId)) return state;
  return {
    ...state,
    prompts: [
      ...state.prompts,
      {
        requestId: ev.requestId,
        partition: ev.partition,
        extensionId: ev.extensionId,
        permissions: [...ev.permissions],
        origins: [...ev.origins],
      },
    ],
  };
}

/** Drop a permission prompt once answered. */
export function resolveExtensionPrompt(
  state: ExtensionOverlayState,
  requestId: number,
): ExtensionOverlayState {
  const next = state.prompts.filter((p) => p.requestId !== requestId);
  return next.length === state.prompts.length
    ? state
    : { ...state, prompts: next };
}

/** Human-readable summary of permissions & host origins an extension is requesting. */
export function formatExtensionPermissions(
  prompt: Pick<ExtensionPermissionPrompt, "permissions" | "origins">,
): string {
  const parts: string[] = [];
  if (prompt.permissions.length > 0) {
    parts.push(prompt.permissions.join(", "));
  }
  if (prompt.origins.length > 0) {
    const shown = prompt.origins.slice(0, 2).join(", ");
    const extra = prompt.origins.length > 2
      ? ` (+${prompt.origins.length - 2} more)`
      : "";
    parts.push(`access to ${shown}${extra}`);
  }
  return parts.length > 0 ? parts.join(" and ") : "additional permissions";
}

/** Validate a user-entered unpacked extension directory path before passing to the runtime. */
export function sanitizeExtensionPath(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\0") || /[\r\n]/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/** Sort installed extensions: enabled first, then alphabetically by name. */
export function sortExtensions(
  list: readonly WebExtensionInfo[],
): WebExtensionInfo[] {
  return [...list].sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}
