/**
 * Browser profiles: separate web identities, as Chrome's and Edge's profiles are. Each profile
 * has its own cookies and site data (a persistent storage partition of its own), History and
 * visit counts, bookmarks, favicons, the sites taken off the start page, remembered permission
 * answers and site zoom; later its own saved passwords and passkeys.
 *
 * - **The list** (`profiles.json` in the app-support folder, desktop/profiles.ts; localStorage in
 *   the browser demo) is {@linkcode ProfileStore}, sanitized on every read and write. There is
 *   always a "Default" profile ({@linkcode DEFAULT_PROFILE_ID}), first, which cannot be deleted.
 * - **Default is today's data.** It keeps the partition web tiles always used
 *   ({@linkcode DEFAULT_WEB_PARTITION}) and every store's existing key, so nothing moves and an
 *   existing user sees nothing change. Another profile's data lives under
 *   `profiles/<id>/`: its localStorage keys ({@linkcode profileStorageKey}), its secure-store
 *   entries ({@linkcode profileSecretKey}) and its app-support files
 *   ({@linkcode profileFilePath}), and its web views use {@linkcode profilePartition}.
 * - **A window has a profile.** It is opened with `?profile=<id>` ({@linkcode profileQuery}) and
 *   saves it in its workspace snapshot (and a saved layout keeps it), so a window reopened
 *   without the query gets it back from its snapshot.
 *
 * Pure and client-safe (tests/web_profiles_test.ts).
 *
 * @module
 */

/** The profile every install has: today's data, never deleted. */
export const DEFAULT_PROFILE_ID = "default";

/**
 * Default's storage partition: the one every web tile used before profiles (persistent, so
 * logins survive a restart). lib/web/native-engine.ts's `WEB_PARTITION`.
 */
export const DEFAULT_WEB_PARTITION = "qutty-web";

/** The query parameter that gives a window its profile. */
const PROFILE_PARAM = "profile";

/** Where every non-Default profile's data lives: localStorage keys, secrets, files. */
const PROFILE_DATA_PREFIX = "profiles/";

/** The most profiles kept (Default included). */
export const MAX_PROFILES = 24;
/** The longest profile name. */
export const MAX_PROFILE_NAME = 40;

/**
 * A profile id: Default's, or `p-` and hex ({@linkcode newProfileId}). Kept short and plain, so
 * a partition name stays within Denext's 64 characters and a path segment is safe.
 */
const ID = /^(?:default|p-[a-z0-9]{4,24})$/;

/** The colours a profile can have (the bar's edge and chip), the first is Default's. */
export const PROFILE_COLORS: readonly string[] = [
  "#7a8699",
  "#4f8cff",
  "#2fb67c",
  "#e0a030",
  "#e5534b",
  "#c062d9",
  "#1fb5c4",
  "#e86fa5",
];

/** One profile. */
export interface BrowserProfile {
  id: string;
  name: string;
  /** `#rrggbb` (one of {@linkcode PROFILE_COLORS} when made here). */
  color: string;
  /** A short mark shown before the name (an emoji or a letter), if any. */
  icon?: string;
  /** When it was made (ms since the epoch; 0 for Default). */
  createdAt: number;
}

/** The profiles, Default first. */
export interface ProfileStore {
  v: 1;
  profiles: BrowserProfile[];
}

/** Default as a fresh install has it. */
const DEFAULT_PROFILE: BrowserProfile = {
  id: DEFAULT_PROFILE_ID,
  name: "Default",
  color: PROFILE_COLORS[0],
  createdAt: 0,
};

/** The list with Default only. */
export function emptyProfileStore(): ProfileStore {
  return { v: 1, profiles: [{ ...DEFAULT_PROFILE }] };
}

/** Whether `id` is a well-formed profile id. */
export function isProfileId(id: unknown): id is string {
  return typeof id === "string" && ID.test(id);
}

/** A fresh profile id (`p-` and 8 hex digits). */
export function newProfileId(
  random: () => Uint8Array = () => crypto.getRandomValues(new Uint8Array(4)),
): string {
  return `p-${
    [...random()].map((b) => b.toString(16).padStart(2, "0")).join("")
  }`;
}

/** A name as typed or stored: one line, trimmed, at most {@linkcode MAX_PROFILE_NAME}. */
function cleanProfileName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  // deno-lint-ignore no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ")
    .trim().slice(0, MAX_PROFILE_NAME).trim();
}

const COLOR = /^#[0-9a-f]{6}$/;

/** A stored colour, or `fallback` when it is not `#rrggbb`. */
function cleanColor(raw: unknown, fallback: string): string {
  const c = typeof raw === "string" ? raw.toLowerCase() : "";
  return COLOR.test(c) ? c : fallback;
}

/** A stored icon: a few characters of one line (an emoji or a letter), else none. */
function cleanIcon(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const icon = cleanProfileName(raw);
  return icon && [...icon].length <= 4 && icon.length <= 16 ? icon : undefined;
}

/** One profile from storage or a page (untrusted), or `undefined`. */
function sanitizeProfile(raw: unknown): BrowserProfile | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (!isProfileId(r.id)) return undefined;
  const isDefault = r.id === DEFAULT_PROFILE_ID;
  const name = cleanProfileName(r.name) || (isDefault ? "Default" : "");
  if (!name) return undefined;
  const icon = cleanIcon(r.icon);
  const at = typeof r.createdAt === "number" && Number.isFinite(r.createdAt) &&
      r.createdAt > 0
    ? Math.floor(r.createdAt)
    : 0;
  return {
    id: r.id,
    name,
    color: cleanColor(r.color, PROFILE_COLORS[isDefault ? 0 : 1]),
    ...(icon ? { icon } : {}),
    createdAt: isDefault ? 0 : at,
  };
}

/**
 * The list from storage or a page (untrusted): well-formed profiles, unique ids, at most
 * {@linkcode MAX_PROFILES}, with Default always there and first.
 */
export function sanitizeProfiles(raw: unknown): ProfileStore {
  const list = raw && typeof raw === "object" &&
      Array.isArray((raw as { profiles?: unknown }).profiles)
    ? (raw as { profiles: unknown[] }).profiles
    : [];
  const seen = new Set<string>();
  let def: BrowserProfile = { ...DEFAULT_PROFILE };
  const rest: BrowserProfile[] = [];
  for (const item of list.slice(0, MAX_PROFILES * 4)) {
    const p = sanitizeProfile(item);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    if (p.id === DEFAULT_PROFILE_ID) def = p;
    else if (rest.length < MAX_PROFILES - 1) rest.push(p);
  }
  return { v: 1, profiles: [def, ...rest] };
}

/** Profile `id` of `store`, or `undefined`. */
function findProfile(
  store: ProfileStore,
  id: string | undefined,
): BrowserProfile | undefined {
  return id === undefined ? undefined : store.profiles.find((p) => p.id === id);
}

/**
 * `store` with a new profile named `name` (its colour the next unused one unless given); the
 * store unchanged (and `profile` undefined) when the name is empty or the list is full.
 */
export function addProfile(
  store: ProfileStore,
  spec: { name: string; color?: string; icon?: string },
  now: number,
  id: string = newProfileId(),
): { store: ProfileStore; profile?: BrowserProfile } {
  const name = cleanProfileName(spec.name);
  if (!name || store.profiles.length >= MAX_PROFILES || !isProfileId(id)) {
    return { store };
  }
  if (findProfile(store, id)) return { store };
  const used = new Set(store.profiles.map((p) => p.color));
  const color = spec.color ??
    PROFILE_COLORS.slice(1).find((c) => !used.has(c)) ??
    PROFILE_COLORS[
      1 + (store.profiles.length - 1) % (PROFILE_COLORS.length - 1)
    ];
  const profile = sanitizeProfile({ ...spec, id, name, color, createdAt: now });
  if (!profile) return { store };
  return { store: { v: 1, profiles: [...store.profiles, profile] }, profile };
}

/** Change profile `id` (its name, colour or icon); an empty name keeps the old one. */
export function updateProfile(
  store: ProfileStore,
  id: string,
  patch: { name?: string; color?: string; icon?: string | null },
): ProfileStore {
  const was = findProfile(store, id);
  if (!was) return store;
  const name = patch.name === undefined
    ? was.name
    : cleanProfileName(patch.name) || was.name;
  const { icon: _icon, ...base } = was;
  const icon = patch.icon === null ? undefined : patch.icon ?? was.icon;
  const next = sanitizeProfile({
    ...base,
    name,
    color: patch.color ?? was.color,
    ...(icon ? { icon } : {}),
  });
  if (!next || JSON.stringify(next) === JSON.stringify(was)) return store;
  return {
    v: 1,
    profiles: store.profiles.map((p) => (p.id === id ? next : p)),
  };
}

/** `store` without profile `id` (Default is never removed). */
export function removeProfile(store: ProfileStore, id: string): ProfileStore {
  if (id === DEFAULT_PROFILE_ID || !findProfile(store, id)) return store;
  return { v: 1, profiles: store.profiles.filter((p) => p.id !== id) };
}

/** The ids `before` had and `after` has not: the profiles deleted (their data goes). */
export function removedProfiles(
  before: ProfileStore,
  after: ProfileStore,
): string[] {
  const kept = new Set(after.profiles.map((p) => p.id));
  return before.profiles.map((p) => p.id).filter((id) =>
    id !== DEFAULT_PROFILE_ID && !kept.has(id)
  );
}

// ---------------------------------------------------------------------------------------------
// Where a profile's data lives
// ---------------------------------------------------------------------------------------------

/** Whether `id` is Default (or no profile at all: Default too). */
export function isDefaultProfile(id: string | undefined): boolean {
  return id === undefined || id === DEFAULT_PROFILE_ID;
}

/**
 * Profile `id`'s web views' storage partition: Default's is the one web tiles always used;
 * another's is `persist:profile-<id>`. Denext 4.25 has no `persist:` prefix of its own: any
 * partition name not starting with `ephemeral` is persistent, so this one is, and `persist:`
 * only says so to a reader. At most 64 characters (Denext's limit), which an id keeps.
 */
export function profilePartition(id: string | undefined): string {
  if (isDefaultProfile(id) || !isProfileId(id)) return DEFAULT_WEB_PARTITION;
  return `persist:profile-${id}`;
}

/** The folder prefix of profile `id`'s data (`profiles/<id>/`; `""` for Default). */
export function profileDataPrefix(id: string | undefined): string {
  return isDefaultProfile(id) || !isProfileId(id)
    ? ""
    : `${PROFILE_DATA_PREFIX}${id}/`;
}

/**
 * The localStorage key profile `id` keeps a store under: Default's is the store's own key
 * (today's data), another's is `profiles/<id>/<key>`.
 */
export function profileStorageKey(id: string | undefined, key: string): string {
  return `${profileDataPrefix(id)}${key}`;
}

/**
 * The secure-store key (Keychain, credential vault, Secret Service) profile `id` keeps a secret
 * under: `key` for Default, `profiles/<id>/<key>` for another. Saved passwords (`password.<id>`)
 * and passkeys adopt it when they land.
 */
export function profileSecretKey(id: string | undefined, key: string): string {
  return `${profileDataPrefix(id)}${key}`;
}

/**
 * The app-support path (relative, `/`-separated) of profile `id`'s file `name`: `name` for
 * Default, `profiles/<id>/<name>` for another (desktop/profiles.ts removes that folder's files
 * when the profile is deleted).
 */
export function profileFilePath(id: string | undefined, name: string): string {
  return `${profileDataPrefix(id)}${name}`;
}

/** The storage a profile's keys are wiped from (localStorage, or a stub). */
export interface WipeStorage {
  readonly length: number;
  key(index: number): string | null;
  removeItem(key: string): void;
}

/**
 * Delete profile `id`'s localStorage data: every key under `profiles/<id>/` (History, visits,
 * bookmarks, favicons, permissions, zoom and anything added later). Default's keys are never
 * touched. The keys removed.
 */
export function wipeProfileStorage(
  storage: WipeStorage,
  id: string,
): string[] {
  const prefix = profileDataPrefix(id);
  if (!prefix) return [];
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k !== null && k.startsWith(prefix)) keys.push(k);
  }
  for (const k of keys) storage.removeItem(k);
  return keys;
}

// ---------------------------------------------------------------------------------------------
// A window's profile
// ---------------------------------------------------------------------------------------------

/** The profile in a page's query (`location.search`), or `undefined` (none, or not an id). */
export function profileFromQuery(search: string): string | undefined {
  let id: string | null;
  try {
    id = new URLSearchParams(search).get(PROFILE_PARAM);
  } catch {
    return undefined;
  }
  return isProfileId(id) ? id : undefined;
}

/** The query that opens a window with profile `id` (`""` for Default: no query needed). */
export function profileQuery(id: string | undefined): string {
  return isDefaultProfile(id) || !isProfileId(id)
    ? ""
    : `?${PROFILE_PARAM}=${encodeURIComponent(id)}`;
}

/** `query` (`""` or `?a=b…`) with profile `id`'s parameter added (unchanged for Default). */
export function withProfileQuery(
  query: string,
  id: string | undefined,
): string {
  const own = profileQuery(id);
  if (!own) return query;
  return query ? `${query}&${own.slice(1)}` : own;
}

/**
 * The profile a window uses: its query's when it has one (a window opened for a profile), else
 * the one its saved workspace or layout names, else Default.
 */
export function windowProfileOf(
  fromQuery: string | undefined,
  saved: unknown,
): string {
  if (fromQuery !== undefined) return fromQuery;
  return isProfileId(saved) ? saved : DEFAULT_PROFILE_ID;
}
