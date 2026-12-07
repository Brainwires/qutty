/**
 * Private windows (Shell → New Private Window, ⌘⇧N): a workspace window whose web tiles browse in
 * a storage partition of their own that lives in memory only (Denext's `ephemeral:` partitions:
 * cookies, cache and site storage never reach the disk and are gone with the app), and that
 * records nothing: no History, no visit counts, no favicons, and no saved session (the window is
 * never restored). Downloads still go to Downloads. Terminals and Coding tiles in a private window
 * are as anywhere else: privacy is about web state.
 *
 * The window is opened with `?private=<workspace id>` (lib/workspace/windows.ts
 * `workspaceWindow`); its page reads it once ({@linkcode privateWindowId}). The partition is
 * `ephemeral:<that id>` ({@linkcode privatePartition}), so two private windows never share one,
 * and a workspace id is never reused, so a closed private window's partition is never opened
 * again. Pure and client-safe (tests/web_private_test.ts).
 *
 * @module
 */

/** The query parameter that makes a window private. */
const PRIVATE_PARAM = "private";

/** A workspace id as a private window's query carries it (`ws-` and hex: windows.ts). */
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;

/**
 * The private window id in a page's query (`location.search`), or `undefined` for a normal
 * window. Anything but a plain id is ignored (the window is then a normal one).
 */
export function privateWindowId(search: string): string | undefined {
  let id: string | null;
  try {
    id = new URLSearchParams(search).get(PRIVATE_PARAM);
  } catch {
    return undefined;
  }
  return id !== null && ID.test(id) ? id : undefined;
}

/** The query that opens workspace `id`'s window as a private one. */
export function privateQuery(id: string): string {
  return `?${PRIVATE_PARAM}=${encodeURIComponent(id)}`;
}

/** The in-memory storage partition of private window `id`'s web tiles (Denext: ≤ 64 chars). */
export function privatePartition(id: string): string {
  return `ephemeral:${id}`.slice(0, 64);
}

/** What a window's web tiles may keep. */
export interface WebRecording {
  /** History and the address field's visit counts (lib/web/visits.ts). */
  history: boolean;
  /** The favicon cache (lib/web/favicon.ts). */
  favicons: boolean;
  /** The workspace's snapshot (its tiles come back at the next launch). */
  session: boolean;
  /** Each site's zoom level and its "always allow / deny" permission answers. */
  siteSettings: boolean;
}

/** What a normal window keeps. */
const RECORD_ALL: WebRecording = {
  history: true,
  favicons: true,
  session: true,
  siteSettings: true,
};
/** What a private window keeps: nothing. */
const RECORD_NONE: WebRecording = {
  history: false,
  favicons: false,
  session: false,
  siteSettings: false,
};

/** What a window keeps: everything, or (private) nothing. */
export function webRecording(isPrivate: boolean): WebRecording {
  return isPrivate ? RECORD_NONE : RECORD_ALL;
}

/**
 * Apply `change` to a store's value only when `allowed`: how every write a private window must
 * not make is gated (`next(value)` is the change; without `allowed` the value stays).
 */
export function recordIf<T>(
  allowed: boolean,
  store: { get(): T; set(value: T): void },
  next: (value: T) => T,
): void {
  if (!allowed) return;
  const was = store.get();
  const now = next(was);
  if (now !== was) store.set(now);
}

/** A workspace window's title, with "Private" for a private one. */
export function privateTitle(title: string, isPrivate: boolean): string {
  return isPrivate ? `${title} — Private` : title;
}
