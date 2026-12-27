/**
 * Browser Memory Saver (Sleeping Tabs), live tab RAM/audio telemetry registry,
 * and collapsible Tab Group bar helpers.
 *
 * Pure and DOM-free (tests/web_tab_sleep_test.ts).
 *
 * @module
 */

import type { SyncStorage } from "./synced.ts";
import { isLocalPage } from "./url.ts";

/** `localStorage` key for Memory Saver configuration. */
export const MEMORY_SAVER_STORAGE_KEY = "qutty.web.memorySaver.v1";

/** Offered idle timeout choices (minutes) in Settings → Browser → Memory Saver. */
export const TAB_SLEEP_IDLE_OPTIONS = [5, 15, 30, 60] as const;

const MIN_IDLE_MINUTES = 1;
const MAX_IDLE_MINUTES = 24 * 60;

/** Persisted Memory Saver (Sleeping Tabs) configuration. */
export interface TabSleepConfig {
  enabled: boolean;
  idleMinutes: number;
  excludeAudio: boolean;
  excludePinned: boolean;
}

/** Default Memory Saver configuration (opt-in, 30m idle, audio & pinned protected). */
export const DEFAULT_TAB_SLEEP_CONFIG: TabSleepConfig = {
  enabled: false,
  idleMinutes: 30,
  excludeAudio: true,
  excludePinned: true,
};

/** Metadata retained while a web tab's renderer view is disposed to save RAM. */
export interface SleepingTabSnapshot {
  tileId: string;
  url: string;
  title: string;
  favicon?: string;
  sleptAt: number;
  savedRssBytes?: number;
  /**
   * `"restored"` when deferred at startup/session restore (never mounted yet);
   * `"background"` when opened as a background tab (stays unmounted until focused so media never autoplays);
   * `"idle"` for Memory Saver.
   */
  reason?: "idle" | "restored" | "background";
}

/** Tab inputs evaluated by {@linkcode shouldSleepTab}. */
export interface TabSleepCandidate {
  tileId: string;
  isWeb: boolean;
  focused: boolean;
  lastActiveAt: number;
  playingAudio?: boolean;
  pinned?: boolean;
  sleeping?: boolean;
  url?: string;
}

/** Supported browser tab-group accent colours. */
export type TabGroupColor =
  | "blue"
  | "green"
  | "amber"
  | "rose"
  | "purple"
  | "teal";

const TAB_GROUP_COLORS = new Set<TabGroupColor>([
  "blue",
  "green",
  "amber",
  "rose",
  "purple",
  "teal",
]);

/** Collapsible browser tab-group metadata used in the switcher bar. */
export interface TabGroupMeta {
  id: string;
  name: string;
  color: TabGroupColor;
  collapsed: boolean;
}

/** Minimal tab record accepted by {@linkcode groupTabsForBar}. */
export interface BarTabEntry {
  id: string;
  groupId?: string;
  sleeping?: boolean;
  rssBytes?: number;
  savedRssBytes?: number;
}

/** One entry produced by {@linkcode groupTabsForBar}. */
export type BarTabBucket<T extends BarTabEntry> =
  | { kind: "tab"; tab: T }
  | {
    kind: "group";
    group: TabGroupMeta;
    tabs: T[];
    visibleTabs: T[];
    sleepingCount: number;
    activeRssBytes: number;
  };

/** Aggregated active and reclaimed memory across web tabs. */
export interface TabMemorySummary {
  activeRssBytes: number;
  reclaimedRssBytes: number;
  activeCount: number;
  sleepingCount: number;
}

/** Map a workspace group tint or tab-group colour name into {@linkcode TabGroupColor}. */
export function toTabGroupColor(color: string | undefined): TabGroupColor {
  if (color && TAB_GROUP_COLORS.has(color as TabGroupColor)) {
    return color as TabGroupColor;
  }
  switch (color) {
    case "red":
      return "rose";
    case "orange":
      return "amber";
    case "yellow":
      return "teal";
    case "green":
      return "green";
    case "purple":
      return "purple";
    case "blue":
    default:
      return "blue";
  }
}

/** Sanitize untrusted JSON or storage values into a valid {@linkcode TabSleepConfig}. */
export function sanitizeTabSleepConfig(raw: unknown): TabSleepConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_TAB_SLEEP_CONFIG };
  }
  const r = raw as Record<string, unknown>;
  const enabled = typeof r.enabled === "boolean"
    ? r.enabled
    : DEFAULT_TAB_SLEEP_CONFIG.enabled;
  const rawMinutes = typeof r.idleMinutes === "number" &&
      Number.isFinite(r.idleMinutes)
    ? Math.round(r.idleMinutes)
    : DEFAULT_TAB_SLEEP_CONFIG.idleMinutes;
  const idleMinutes = Math.min(
    MAX_IDLE_MINUTES,
    Math.max(MIN_IDLE_MINUTES, rawMinutes),
  );
  const excludeAudio = typeof r.excludeAudio === "boolean"
    ? r.excludeAudio
    : DEFAULT_TAB_SLEEP_CONFIG.excludeAudio;
  const excludePinned = typeof r.excludePinned === "boolean"
    ? r.excludePinned
    : DEFAULT_TAB_SLEEP_CONFIG.excludePinned;
  return { enabled, idleMinutes, excludeAudio, excludePinned };
}

function defaultStorage(): SyncStorage | null {
  try {
    return (globalThis as { localStorage?: SyncStorage }).localStorage ?? null;
  } catch {
    return null;
  }
}

const configListeners = new Set<(config: TabSleepConfig) => void>();

function handleConfigStorageEvent(e: Event): void {
  const key = (e as { key?: string | null }).key;
  if (key !== MEMORY_SAVER_STORAGE_KEY && key !== null) return;
  const next = loadTabSleepConfig();
  for (const fn of [...configListeners]) fn(next);
}

/** Load {@linkcode TabSleepConfig} from `localStorage` (or an injected stub). */
export function loadTabSleepConfig(
  storage: SyncStorage | null = defaultStorage(),
): TabSleepConfig {
  if (!storage) return { ...DEFAULT_TAB_SLEEP_CONFIG };
  try {
    const raw = storage.getItem(MEMORY_SAVER_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TAB_SLEEP_CONFIG };
    return sanitizeTabSleepConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_TAB_SLEEP_CONFIG };
  }
}

/** Save {@linkcode TabSleepConfig} to `localStorage` (or an injected stub) and notify listeners. */
export function saveTabSleepConfig(
  config: TabSleepConfig,
  storage: SyncStorage | null = defaultStorage(),
): TabSleepConfig {
  const clean = sanitizeTabSleepConfig(config);
  try {
    storage?.setItem(MEMORY_SAVER_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    /* storage quota or private mode: still notify in-memory listeners */
  }
  if (storage === defaultStorage()) {
    for (const fn of [...configListeners]) fn(clean);
  }
  return clean;
}

/** Subscribe to Memory Saver config changes (in-window saves and cross-window `storage` events). */
export function onTabSleepConfig(
  cb: (config: TabSleepConfig) => void,
): () => void {
  if (
    configListeners.size === 0 &&
    typeof globalThis.addEventListener === "function"
  ) {
    globalThis.addEventListener("storage", handleConfigStorageEvent);
  }
  configListeners.add(cb);
  return () => {
    configListeners.delete(cb);
    if (
      configListeners.size === 0 &&
      typeof globalThis.removeEventListener === "function"
    ) {
      globalThis.removeEventListener("storage", handleConfigStorageEvent);
    }
  };
}

/**
 * Decide whether `tab` should be put to sleep at timestamp `now` under `config`.
 *
 * Returns `true` only when Memory Saver is enabled, `tab` is an unfocused, non-sleeping
 * web tab whose URL is not a local start/blank page, is not excluded by audio/pinned
 * guards, and has been idle for at least `config.idleMinutes` minutes.
 */
export function shouldSleepTab(
  tab: TabSleepCandidate,
  config: TabSleepConfig,
  now: number = Date.now(),
): boolean {
  if (!config.enabled) return false;
  if (!tab.isWeb || tab.focused || tab.sleeping) return false;
  if (config.excludeAudio && tab.playingAudio) return false;
  if (config.excludePinned && tab.pinned) return false;
  if (
    tab.url !== undefined && (tab.url.trim() === "" || isLocalPage(tab.url))
  ) {
    return false;
  }
  if (
    !Number.isFinite(config.idleMinutes) ||
    config.idleMinutes <= 0 ||
    !Number.isFinite(tab.lastActiveAt) ||
    !Number.isFinite(now)
  ) {
    return false;
  }
  return now - tab.lastActiveAt >= config.idleMinutes * 60_000;
}

/**
 * Whether a web tile restored from a saved session should stay deferred (unmounted) until
 * the user activates it, preventing background tabs from autoplaying media or burning RAM at
 * startup.
 */
export function shouldDeferRestoredWebTab(opts: {
  hasWeb: boolean;
  focused: boolean;
  url: string | undefined;
}): boolean {
  if (!opts.hasWeb || opts.focused) return false;
  const url = opts.url?.trim() ?? "";
  return url.length > 0 && !isLocalPage(url);
}

/**
 * Whether a newly opened background web tab (right-click "Open Link in New Tab", ⌘/Ctrl-click,
 * or middle-click) should stay deferred (unmounted) until the user activates it, preventing
 * background videos/audio from autoplaying while the user stays on the current page.
 */
export function shouldDeferBackgroundWebTab(opts: {
  hasWeb: boolean;
  background: boolean;
  focused: boolean;
  url: string | undefined;
}): boolean {
  if (!opts.background) return false;
  return shouldDeferRestoredWebTab(opts);
}

/**
 * Whether a web tile's engine view should be mounted right now.
 *
 * - While awake (`!sleeping`), mount whenever the URL is embeddable.
 * - While sleeping (`sleeping`), only remain mounted when the engine supports native OS
 *   suspension AND a view is already mounted (`alreadyMounted`). A tab deferred at startup has
 *   never been mounted and must not create a web view until woken.
 */
export function shouldMountWebView(opts: {
  embeddable: boolean;
  sleeping: boolean;
  nativeSuspend: boolean;
  alreadyMounted: boolean;
}): boolean {
  if (!opts.embeddable) return false;
  if (!opts.sleeping) return true;
  return opts.nativeSuspend && opts.alreadyMounted;
}

/**
 * Format resident memory bytes as a compact tab badge label (e.g. `"142 MB"`, `"<1 MB"`, `"1.5 GB"`).
 * Returns `null` for missing, zero, negative, or non-finite values.
 */
export function formatRssMb(bytes: number | undefined | null): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) {
    return null;
  }
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return "<1 MB";
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return `${Math.round(mb)} MB`;
}

/** Compute total active RAM, reclaimed RAM from sleeping tabs, and tab counts. */
export function summarizeTabMemory(
  tabs: readonly Pick<BarTabEntry, "sleeping" | "rssBytes" | "savedRssBytes">[],
): TabMemorySummary {
  let activeRssBytes = 0;
  let reclaimedRssBytes = 0;
  let activeCount = 0;
  let sleepingCount = 0;
  for (const tab of tabs) {
    if (tab.sleeping) {
      sleepingCount++;
      if (
        typeof tab.savedRssBytes === "number" &&
        Number.isFinite(tab.savedRssBytes) &&
        tab.savedRssBytes > 0
      ) {
        reclaimedRssBytes += tab.savedRssBytes;
      }
    } else {
      activeCount++;
      if (
        typeof tab.rssBytes === "number" &&
        Number.isFinite(tab.rssBytes) &&
        tab.rssBytes > 0
      ) {
        activeRssBytes += tab.rssBytes;
      }
    }
  }
  return { activeRssBytes, reclaimedRssBytes, activeCount, sleepingCount };
}

/**
 * Organize bar tabs into collapsible group buckets in bar order.
 *
 * Each group is placed at the position of its first member in `tabs`. When a group is
 * collapsed, `visibleTabs` is empty while `tabs`, `sleepingCount`, and `activeRssBytes`
 * retain the full group totals for the group pill.
 */
export function groupTabsForBar<T extends BarTabEntry>(
  tabs: readonly T[],
  groups: readonly TabGroupMeta[],
): BarTabBucket<T>[] {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const buckets: BarTabBucket<T>[] = [];
  const placed = new Map<
    string,
    Extract<BarTabBucket<T>, { kind: "group" }>
  >();

  for (const tab of tabs) {
    const group = tab.groupId ? byId.get(tab.groupId) : undefined;
    if (!group) {
      buckets.push({ kind: "tab", tab });
      continue;
    }
    let bucket = placed.get(group.id);
    if (!bucket) {
      bucket = {
        kind: "group",
        group,
        tabs: [],
        visibleTabs: [],
        sleepingCount: 0,
        activeRssBytes: 0,
      };
      placed.set(group.id, bucket);
      buckets.push(bucket);
    }
    bucket.tabs.push(tab);
    if (!group.collapsed) bucket.visibleTabs.push(tab);
    if (tab.sleeping) {
      bucket.sleepingCount++;
    } else if (
      typeof tab.rssBytes === "number" &&
      Number.isFinite(tab.rssBytes) &&
      tab.rssBytes > 0
    ) {
      bucket.activeRssBytes += tab.rssBytes;
    }
  }

  return buckets;
}

// ---------------------------------------------------------------------------
// Live Per-Tab Web Runtime Telemetry & Sleep Control Registry
// ---------------------------------------------------------------------------

/** In-page script evaluated inside a web view to detect active unmuted media playback. */
export const AUDIO_DETECT_SCRIPT =
  `(() => { try { const els = document.querySelectorAll("audio, video"); for (const el of els) { if (!el.paused && !el.ended && !el.muted && el.volume > 0 && el.readyState >= 2) return true; } return false; } catch { return false; } })()`;

/** Live runtime telemetry and sleep/wake handles for a mounted web tile. */
export interface WebTabRuntimeState {
  tileId: string;
  url: string;
  title: string;
  sleeping: SleepingTabSnapshot | null;
  rssBytes?: number;
  playingAudio: boolean;
  lastActiveAt: number;
  sleep(): void;
  wake(): void;
}

const runtimeRegistry = new Map<string, WebTabRuntimeState>();
const runtimeListeners = new Set<() => void>();

function notifyRuntimes(): void {
  for (const fn of [...runtimeListeners]) fn();
}

/** Register or update a web tile's live telemetry & sleep controls. */
export function registerWebTabRuntime(entry: WebTabRuntimeState): void {
  runtimeRegistry.set(entry.tileId, entry);
  notifyRuntimes();
}

/** Remove a closed web tile from the live telemetry registry. */
export function unregisterWebTabRuntime(tileId: string): void {
  if (runtimeRegistry.delete(tileId)) notifyRuntimes();
}

/** Look up a single web tile's live telemetry & sleep controls. */
export function getWebTabRuntime(
  tileId: string,
): WebTabRuntimeState | undefined {
  return runtimeRegistry.get(tileId);
}

/** Snapshot all currently mounted web tiles' telemetry & sleep states. */
export function listWebTabRuntimes(): WebTabRuntimeState[] {
  return [...runtimeRegistry.values()];
}

/** Subscribe to changes in the live web tab telemetry registry. */
export function onWebTabRuntimes(cb: () => void): () => void {
  runtimeListeners.add(cb);
  return () => void runtimeListeners.delete(cb);
}
