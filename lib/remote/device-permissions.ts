/**
 * Remote device permission tiers and instant kill-switch policy for Qutty Remote.
 *
 * Permission tiers:
 * - `"full"`: view, chat, approve tool calls, run commands, and trigger app updates.
 * - `"limited"`: monitor (`"view"`) and `"chat"` only; strictly denied
 *   `"approve-tool"`, `"run-command"`, and `"update-app"`.
 * - Revoked devices are denied all actions.
 *
 * Pure and client-safe.
 *
 * @module
 */

export type RemoteDeviceTier = "full" | "limited";

export type RemoteDeviceAction =
  | "view"
  | "chat"
  | "approve-tool"
  | "run-command"
  | "update-app";

export interface PairedRemoteDevice {
  id: string;
  name: string;
  platform: string;
  tier: RemoteDeviceTier;
  pairedAt: number;
  lastSeenAt: number;
  revoked?: boolean;
}

export interface RemoteAccessPolicy {
  devices: PairedRemoteDevice[];
  accessEpoch: number;
  lastResetAt: number | null;
}

export interface RegisterRemoteDeviceInput {
  id: string;
  name: string;
  platform: string;
  tier?: RemoteDeviceTier;
  pairedAt?: number;
  lastSeenAt?: number;
}

export const DEFAULT_REMOTE_ACCESS_POLICY: RemoteAccessPolicy = {
  devices: [],
  accessEpoch: 0,
  lastResetAt: null,
};

function isValidTier(value: unknown): value is RemoteDeviceTier {
  return value === "full" || value === "limited";
}

function sanitizeTimestamp(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : fallback;
}

function sanitizeDevice(raw: unknown): PairedRemoteDevice | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  if (!id) return null;

  const name = typeof obj.name === "string" && obj.name.trim()
    ? obj.name.trim()
    : "Unnamed device";
  const platform = typeof obj.platform === "string" && obj.platform.trim()
    ? obj.platform.trim()
    : "unknown";
  // Fail closed to "limited" when tier is missing or invalid.
  const tier: RemoteDeviceTier = isValidTier(obj.tier) ? obj.tier : "limited";
  const pairedAt = sanitizeTimestamp(obj.pairedAt, 0);
  const lastSeenAt = sanitizeTimestamp(obj.lastSeenAt, pairedAt);
  const device: PairedRemoteDevice = {
    id,
    name,
    platform,
    tier,
    pairedAt,
    lastSeenAt,
  };
  if (obj.revoked === true) {
    device.revoked = true;
  }
  return device;
}

/** Validate and normalize a persisted or untrusted remote access policy. */
export function sanitizeRemoteAccessPolicy(raw: unknown): RemoteAccessPolicy {
  if (!raw || typeof raw !== "object") {
    return {
      devices: [],
      accessEpoch: DEFAULT_REMOTE_ACCESS_POLICY.accessEpoch,
      lastResetAt: DEFAULT_REMOTE_ACCESS_POLICY.lastResetAt,
    };
  }
  const obj = raw as Record<string, unknown>;
  const accessEpoch =
    typeof obj.accessEpoch === "number" && Number.isFinite(obj.accessEpoch) &&
      obj.accessEpoch >= 0
      ? Math.trunc(obj.accessEpoch)
      : 0;
  const lastResetAt =
    typeof obj.lastResetAt === "number" && Number.isFinite(obj.lastResetAt) &&
      obj.lastResetAt >= 0
      ? Math.trunc(obj.lastResetAt)
      : null;

  const seen = new Set<string>();
  const devices: PairedRemoteDevice[] = [];
  if (Array.isArray(obj.devices)) {
    for (const item of obj.devices) {
      const clean = sanitizeDevice(item);
      if (!clean || seen.has(clean.id)) continue;
      seen.add(clean.id);
      devices.push(clean);
    }
  }

  return {
    devices,
    accessEpoch,
    lastResetAt,
  };
}

/**
 * Register a newly paired remote device or update an existing device with the
 * same ID. Defaults new devices to `"limited"` (least privilege) unless a tier
 * is explicitly specified.
 */
export function registerRemoteDevice(
  policy: RemoteAccessPolicy,
  input: RegisterRemoteDeviceInput,
  now = Date.now(),
): RemoteAccessPolicy {
  const id = input.id.trim();
  if (!id) {
    return {
      ...policy,
      devices: policy.devices.map((d) => ({ ...d })),
    };
  }

  const ts = sanitizeTimestamp(now, 0);
  const existingIndex = policy.devices.findIndex((d) => d.id === id);
  const existing = existingIndex >= 0 ? policy.devices[existingIndex] : null;

  const tier: RemoteDeviceTier = isValidTier(input.tier)
    ? input.tier
    : existing?.tier ?? "limited";
  const nextDevice: PairedRemoteDevice = {
    id,
    name: input.name.trim() || existing?.name || "Unnamed device",
    platform: input.platform.trim() || existing?.platform || "unknown",
    tier,
    pairedAt: sanitizeTimestamp(input.pairedAt, existing?.pairedAt ?? ts),
    lastSeenAt: sanitizeTimestamp(input.lastSeenAt, ts),
  };

  const devices = policy.devices.map((d) => ({ ...d }));
  if (existingIndex >= 0) {
    devices[existingIndex] = nextDevice;
  } else {
    devices.push(nextDevice);
  }

  return {
    ...policy,
    devices,
  };
}

/** Update the permission tier (`"full"` or `"limited"`) of a paired device. */
export function setRemoteDeviceTier(
  policy: RemoteAccessPolicy,
  deviceId: string,
  tier: RemoteDeviceTier,
): RemoteAccessPolicy {
  const targetId = deviceId.trim();
  const safeTier: RemoteDeviceTier = isValidTier(tier) ? tier : "limited";
  return {
    ...policy,
    devices: policy.devices.map((d) =>
      d.id === targetId ? { ...d, tier: safeTier } : { ...d }
    ),
  };
}

/** Revoke a paired remote device so all subsequent actions are denied. */
export function revokeRemoteDevice(
  policy: RemoteAccessPolicy,
  deviceId: string,
): RemoteAccessPolicy {
  const targetId = deviceId.trim();
  return {
    ...policy,
    devices: policy.devices.map((d) =>
      d.id === targetId ? { ...d, revoked: true } : { ...d }
    ),
  };
}

const FULL_ALLOWED_ACTIONS: ReadonlySet<RemoteDeviceAction> = new Set([
  "view",
  "chat",
  "approve-tool",
  "run-command",
  "update-app",
]);

const LIMITED_ALLOWED_ACTIONS: ReadonlySet<RemoteDeviceAction> = new Set([
  "view",
  "chat",
]);

/**
 * Authorize whether a remote device may perform `action`.
 * Strictly denies `"approve-tool"`, `"run-command"`, and `"update-app"` for
 * `"limited"` devices, and denies every action for revoked or missing devices.
 */
export function canRemoteDevicePerform(
  device: PairedRemoteDevice | null | undefined,
  action: RemoteDeviceAction,
): boolean {
  if (!device || device.revoked === true) return false;
  if (device.tier === "full") {
    return FULL_ALLOWED_ACTIONS.has(action);
  }
  if (device.tier === "limited") {
    return LIMITED_ALLOWED_ACTIONS.has(action);
  }
  return false;
}

/**
 * Instant kill-switch: increments `accessEpoch` to invalidate all active
 * remote sessions/tokens, clears all paired devices, and records `lastResetAt`.
 */
export function resetAllRemoteAccess(
  policy: RemoteAccessPolicy,
  now = Date.now(),
): RemoteAccessPolicy {
  return {
    devices: [],
    accessEpoch: Math.max(0, Math.trunc(policy.accessEpoch)) + 1,
    lastResetAt: sanitizeTimestamp(now, 0),
  };
}
