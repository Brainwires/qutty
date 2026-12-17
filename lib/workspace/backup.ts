/**
 * Encrypted Workspace Backup & Sync Engine.
 *
 * Pure WebCrypto (`crypto.subtle`) AES-256-GCM + PBKDF2-SHA256 (310,000 iterations, random
 * 16-byte salt & 12-byte IV) portable workspace bundle (`.qutty-backup.json`, schema v1).
 *
 * Zero external crypto dependencies — 100% WebCrypto standard APIs, client-safe and pure.
 *
 * @module
 */

import { SETTINGS_STORAGE_KEY } from "./store.ts";

// ---------------------------------------------------------------------------------------------
// Constants & Types
// ---------------------------------------------------------------------------------------------

export const BACKUP_BUNDLE_FORMAT = "qutty-backup" as const;
export const BACKUP_BUNDLE_VERSION = 1 as const;
const BACKUP_PAYLOAD_SCHEMA = "qutty-workspace-payload" as const;
export const BACKUP_KDF = "PBKDF2-SHA256" as const;
export const PBKDF2_ITERATIONS = 310_000;

const SALT_BYTES = 16;
const IV_BYTES = 12;
const GCM_TAG_MIN_BYTES = 16;
const MIN_ALLOWED_ITERATIONS = 100_000;
const MAX_ALLOWED_ITERATIONS = 5_000_000;

export const SSH_IMPORTED_HOSTS_KEY = "qutty.ssh.imported-hosts.v1";
export const PROFILES_META_KEY = "qutty.profiles.meta.v1";

/** Minimal `localStorage`-compatible interface (works with `localStorage` or test stubs). */
export interface BackupStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type BackupCategory =
  | "settings"
  | "layouts"
  | "bookmarks"
  | "ssh"
  | "prompts"
  | "keybinds"
  | "appearance"
  | "profiles";

export interface BackupCategoryInfo {
  id: BackupCategory;
  label: string;
  description: string;
}

export const BACKUP_CATEGORIES: readonly BackupCategoryInfo[] = [
  {
    id: "settings",
    label: "Settings & Integrations",
    description: "Qutty preferences, plugins, MCP servers, and HUD preferences",
  },
  {
    id: "layouts",
    label: "Saved Layouts",
    description: "Workspace layout patterns, split ratios, and window pins",
  },
  {
    id: "bookmarks",
    label: "Bookmarks & Web Rules",
    description:
      "Bookmarks, site zoom, permissions, and content-blocking rules",
  },
  {
    id: "ssh",
    label: "SSH Connections & Groups",
    description: "Saved SSH host definitions, tags, and connection groups",
  },
  {
    id: "prompts",
    label: "Saved Prompts & Templates",
    description: "Saved coding agent prompts, prompt stash, and prompt history",
  },
  {
    id: "keybinds",
    label: "Custom Keybinds",
    description: "User-defined keyboard shortcuts and leader sequences",
  },
  {
    id: "appearance",
    label: "Skins, Themes & Shaders",
    description: "Theme selection, skins, typography, and terminal CRT/shaders",
  },
  {
    id: "profiles",
    label: "Browser Profiles Metadata",
    description: "Browser profile names, colors, and autofill addresses",
  },
];

const ALL_CATEGORY_IDS: readonly BackupCategory[] = BACKUP_CATEGORIES.map((c) =>
  c.id
);

const APPEARANCE_SETTING_FIELDS = [
  "theme",
  "themeAuto",
  "skin",
  "fontFamily",
  "customFontFamily",
  "fontSize",
  "fontWeight",
  "lineHeight",
  "ligatures",
  "uiSize",
  "chatTextSize",
] as const;

export interface BackupSshHost {
  alias: string;
  hostName?: string;
  user?: string;
  port?: number;
  tags?: string[];
  tint?: string;
  favorite?: boolean;
}

export interface BackupProfileMeta {
  id: string;
  name: string;
  color?: string;
}

export interface WorkspaceBackupPayload {
  schema: typeof BACKUP_PAYLOAD_SCHEMA;
  version: typeof BACKUP_BUNDLE_VERSION;
  exportedAt: string;
  categories: BackupCategory[];
  entries: Partial<Record<BackupCategory, Record<string, string>>>;
  workspace?: {
    sshHosts?: BackupSshHost[];
    browserProfiles?: BackupProfileMeta[];
    appearance?: Record<string, unknown>;
  };
}

export interface BackupBundleSummary {
  itemCount: number;
  categories: BackupCategory[];
}

export interface EncryptedWorkspaceBundle {
  format: typeof BACKUP_BUNDLE_FORMAT;
  version: typeof BACKUP_BUNDLE_VERSION;
  kdf: typeof BACKUP_KDF;
  iterations: number;
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
  createdAt: string;
  summary: BackupBundleSummary;
}

export type WorkspaceBundleHeader = Omit<
  EncryptedWorkspaceBundle,
  "saltB64" | "ivB64" | "ciphertextB64"
>;

export interface CollectBackupOptions {
  /** Categories to include (default: all categories). */
  categories?: readonly BackupCategory[];
  /** Opt in to including ephemeral tokens or session secrets (default: false). */
  includeSecrets?: boolean;
  /** Optional saved SSH hosts from live workspace state. */
  sshHosts?: readonly BackupSshHost[];
  /** Optional browser profiles metadata from live workspace state. */
  browserProfiles?: readonly BackupProfileMeta[];
  /** Optional ISO timestamp override (useful in tests). */
  now?: string;
}

export interface ApplyBackupOptions {
  mode: "merge" | "replace";
  categories?: readonly BackupCategory[];
  includeSecrets?: boolean;
}

export interface ApplyBackupResult {
  restoredKeys: string[];
  skippedKeys: string[];
}

export type PassphraseStrengthLabel =
  | "Empty"
  | "Weak"
  | "Fair"
  | "Good"
  | "Strong";

export interface PassphraseStrength {
  score: 0 | 1 | 2 | 3 | 4;
  label: PassphraseStrengthLabel;
  hint: string;
}

export type BackupErrorCode =
  | "INVALID_JSON"
  | "INVALID_SCHEMA"
  | "EMPTY_PASSPHRASE"
  | "DECRYPT_FAILED"
  | "INVALID_PAYLOAD";

export class WorkspaceBackupError extends Error {
  readonly code: BackupErrorCode;

  constructor(code: BackupErrorCode, message: string) {
    super(message);
    this.name = "WorkspaceBackupError";
    this.code = code;
  }
}

// ---------------------------------------------------------------------------------------------
// Key classification & secret filtering
// ---------------------------------------------------------------------------------------------

const SENSITIVE_KEY_RE =
  /(token|secret|password|passkey|credential|cookie|apikey|api[_-]?key|bearer|oauth|private[_-]?key|session[_-]?(token|key|secret|id)|^auth\.|\.auth\.|authorization)/i;

const EPHEMERAL_KEYS = new Set<string>([
  "qutty.profiles.changed",
  "qutty.companion.looks-reloaded",
  "qutty.companion.quoteDay",
  "qutty.companion.encourageBag",
  "qutty.companion.activity",
  "qutty.demo.session.v1",
  "qutty.coding.lastFolder",
  "qutty.history.v1",
  "qutty.web.favicons.v1",
]);

function stripProfilePrefix(key: string): string {
  const m = /^profiles\/[^/]+\/(.+)$/.exec(key);
  return m ? m[1] : key;
}

/** True when a storage key holds ephemeral runtime state or sensitive tokens/secrets. */
function isSensitiveKey(key: string): boolean {
  const base = stripProfilePrefix(key);
  return SENSITIVE_KEY_RE.test(base) || base.startsWith("password.");
}

function isEphemeralKey(key: string): boolean {
  return EPHEMERAL_KEYS.has(stripProfilePrefix(key));
}

function classifyStorageKey(key: string): BackupCategory | null {
  const base = stripProfilePrefix(key);
  if (
    base === SETTINGS_STORAGE_KEY ||
    base === "qutty.plugins.v1" ||
    base === "qutty.mcpServers.v1" ||
    base === "qutty.hud.enabled" ||
    base === "qutty.voice.speaker" ||
    base === "qutty.companion.floatPosition" ||
    base.startsWith("qutty.settings.")
  ) {
    return "settings";
  }
  if (
    /^qutty\.workspace\.[^.]+\.(v1|pin\.v1)$/.test(base) ||
    base === "qutty.demo.layouts.v1" ||
    base === "qutty.demo.pinned.v1" ||
    base.startsWith("qutty.layouts.")
  ) {
    return "layouts";
  }
  if (
    base === "qutty.bookmarks.v1" ||
    base === "qutty.web.start.hidden.v1" ||
    base === "qutty.web-zoom.v1" ||
    base === "qutty.web-blocking-allowed.v1" ||
    base === "qutty.web-permissions.v1"
  ) {
    return "bookmarks";
  }
  if (base.startsWith("qutty.ssh.")) {
    return "ssh";
  }
  if (
    base.startsWith("qutty.agentPrompts.") ||
    base.startsWith("qutty.prompts.") ||
    base === "qutty.agent.sharedContext.v1"
  ) {
    return "prompts";
  }
  if (
    base === "qutty.user-keybinds.v1" ||
    base.startsWith("qutty.keybinds.")
  ) {
    return "keybinds";
  }
  if (
    base === "qutty.terminal-shader.v1" ||
    base.startsWith("qutty.skins.") ||
    base.startsWith("qutty.theme.")
  ) {
    return "appearance";
  }
  if (
    base === "qutty.demo.profiles.v1" ||
    base === "qutty.web.addresses.v1" ||
    base === PROFILES_META_KEY ||
    (base.startsWith("qutty.profiles.") && base !== "qutty.profiles.changed")
  ) {
    return "profiles";
  }
  return null;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Recursively removes sensitive fields from parsed JSON objects unless opted in. */
function scrubJsonSecrets(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(scrubJsonSecrets);
  }
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(k)) continue;
    out[k] = scrubJsonSecrets(v);
  }
  return out;
}

function sanitizeValueForExport(raw: string, includeSecrets: boolean): string {
  if (includeSecrets) return raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) {
      return JSON.stringify(scrubJsonSecrets(parsed));
    }
  } catch {
    // Plain non-JSON string value.
  }
  return raw;
}

function listStorageKeys(storage: BackupStorage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k !== null) keys.push(k);
  }
  keys.sort();
  return keys;
}

function normalizeCategories(
  categories: readonly BackupCategory[] | undefined,
): BackupCategory[] {
  if (!categories) return [...ALL_CATEGORY_IDS];
  const valid = new Set<BackupCategory>(ALL_CATEGORY_IDS);
  const out: BackupCategory[] = [];
  for (const c of categories) {
    if (valid.has(c) && !out.includes(c)) out.push(c);
  }
  return out;
}

function extractAppearanceFromSettings(
  rawSettings: string | null,
): Record<string, unknown> | undefined {
  if (!rawSettings) return undefined;
  try {
    const parsed: unknown = JSON.parse(rawSettings);
    if (!isPlainObject(parsed)) return undefined;
    const appearance: Record<string, unknown> = {};
    for (const field of APPEARANCE_SETTING_FIELDS) {
      if (field in parsed) appearance[field] = parsed[field];
    }
    return Object.keys(appearance).length > 0 ? appearance : undefined;
  } catch {
    return undefined;
  }
}

function sanitizeSshHosts(hosts: readonly BackupSshHost[]): BackupSshHost[] {
  return hosts
    .filter((h) => typeof h.alias === "string" && h.alias.trim().length > 0)
    .map((h) => ({
      alias: h.alias,
      ...(h.hostName ? { hostName: h.hostName } : {}),
      ...(h.user ? { user: h.user } : {}),
      ...(typeof h.port === "number" ? { port: h.port } : {}),
      ...(Array.isArray(h.tags) && h.tags.length > 0
        ? { tags: [...h.tags] }
        : {}),
      ...(h.tint ? { tint: h.tint } : {}),
      ...(h.favorite ? { favorite: true } : {}),
    }));
}

function sanitizeProfiles(
  profiles: readonly BackupProfileMeta[],
): BackupProfileMeta[] {
  return profiles
    .filter((p) => typeof p.id === "string" && typeof p.name === "string")
    .map((p) => ({
      id: p.id,
      name: p.name,
      ...(p.color ? { color: p.color } : {}),
    }));
}

// ---------------------------------------------------------------------------------------------
// Payload collection & counting
// ---------------------------------------------------------------------------------------------

/**
 * Gather Qutty settings, saved layouts, bookmarks, SSH connections, saved prompts, keybinds,
 * skins/theme selection, and browser profiles metadata from `storage` and optional workspace
 * state. Excludes ephemeral runtime keys and session secrets unless `opts.includeSecrets` is set.
 */
export function collectWorkspaceBackupPayload(
  storage: BackupStorage | null | undefined,
  opts: CollectBackupOptions = {},
): WorkspaceBackupPayload {
  const categories = normalizeCategories(opts.categories);
  const selected = new Set<BackupCategory>(categories);
  const includeSecrets = opts.includeSecrets === true;
  const entries: Partial<Record<BackupCategory, Record<string, string>>> = {};

  if (storage) {
    for (const key of listStorageKeys(storage)) {
      if (!includeSecrets && (isSensitiveKey(key) || isEphemeralKey(key))) {
        continue;
      }
      const cat = classifyStorageKey(key) ??
        (includeSecrets && isSensitiveKey(key) && key.startsWith("qutty.")
          ? "settings"
          : null);
      if (!cat || !selected.has(cat)) continue;
      const val = storage.getItem(key);
      if (val === null) continue;
      const bucket = (entries[cat] ??= {});
      bucket[key] = sanitizeValueForExport(val, includeSecrets);
    }
  }

  const workspace: NonNullable<WorkspaceBackupPayload["workspace"]> = {};
  if (selected.has("ssh") && opts.sshHosts && opts.sshHosts.length > 0) {
    const hosts = sanitizeSshHosts(opts.sshHosts);
    if (hosts.length > 0) workspace.sshHosts = hosts;
  }
  if (
    selected.has("profiles") && opts.browserProfiles &&
    opts.browserProfiles.length > 0
  ) {
    const profiles = sanitizeProfiles(opts.browserProfiles);
    if (profiles.length > 0) workspace.browserProfiles = profiles;
  }
  if (selected.has("appearance") && storage) {
    const appearance = extractAppearanceFromSettings(
      storage.getItem(SETTINGS_STORAGE_KEY),
    );
    if (appearance) workspace.appearance = appearance;
  }

  return {
    schema: BACKUP_PAYLOAD_SCHEMA,
    version: BACKUP_BUNDLE_VERSION,
    exportedAt: opts.now ?? new Date().toISOString(),
    categories,
    entries,
    ...(Object.keys(workspace).length > 0 ? { workspace } : {}),
  };
}

/** Count items per category in a decrypted `WorkspaceBackupPayload`. */
export function countPayloadItemsByCategory(
  payload: WorkspaceBackupPayload,
): Record<BackupCategory, number> {
  const counts: Record<BackupCategory, number> = {
    settings: 0,
    layouts: 0,
    bookmarks: 0,
    ssh: 0,
    prompts: 0,
    keybinds: 0,
    appearance: 0,
    profiles: 0,
  };
  for (const cat of ALL_CATEGORY_IDS) {
    const bucket = payload.entries[cat];
    if (bucket) counts[cat] += Object.keys(bucket).length;
  }
  if (payload.workspace?.sshHosts?.length) {
    counts.ssh += payload.workspace.sshHosts.length;
  }
  if (payload.workspace?.browserProfiles?.length) {
    counts.profiles += payload.workspace.browserProfiles.length;
  }
  if (
    payload.workspace?.appearance &&
    Object.keys(payload.workspace.appearance).length > 0
  ) {
    counts.appearance += 1;
  }
  return counts;
}

// ---------------------------------------------------------------------------------------------
// Base64 & WebCrypto AES-256-GCM + PBKDF2-SHA256
// ---------------------------------------------------------------------------------------------

function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof b64 !== "string" || b64.length === 0) {
    throw new WorkspaceBackupError("INVALID_SCHEMA", "Missing base64 field.");
  }
  try {
    const binary = atob(b64);
    const out = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    throw new WorkspaceBackupError(
      "INVALID_SCHEMA",
      "Backup bundle contains invalid base64 encoding.",
    );
  }
}

function buildAad(iterations: number): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(
    `${BACKUP_BUNDLE_FORMAT}:v${BACKUP_BUNDLE_VERSION}:${BACKUP_KDF}:${iterations}`,
  );
  const out = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  out.set(encoded);
  return out;
}

async function deriveAesGcmKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
  usage: "encrypt" | "decrypt",
): Promise<CryptoKey> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new WorkspaceBackupError(
      "DECRYPT_FAILED",
      "WebCrypto SubtleCrypto is unavailable in this environment.",
    );
  }
  const passBytes = new TextEncoder().encode(passphrase);
  const keyMaterial = await subtle.importKey(
    "raw",
    passBytes,
    { name: "PBKDF2" },
    false,
    ["deriveKey"],
  );
  return await subtle.deriveKey(
    {
      name: "PBKDF2",
      salt,
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}

function parseEncryptedBundle(bundleJson: string): {
  bundle: EncryptedWorkspaceBundle;
  salt: Uint8Array<ArrayBuffer>;
  iv: Uint8Array<ArrayBuffer>;
  ciphertext: Uint8Array<ArrayBuffer>;
} {
  let raw: unknown;
  try {
    raw = JSON.parse(bundleJson);
  } catch {
    throw new WorkspaceBackupError(
      "INVALID_JSON",
      "Invalid backup file: expected valid JSON.",
    );
  }
  if (!isPlainObject(raw)) {
    throw new WorkspaceBackupError(
      "INVALID_SCHEMA",
      "Invalid backup bundle: top-level value must be a JSON object.",
    );
  }
  if (raw.format !== BACKUP_BUNDLE_FORMAT) {
    throw new WorkspaceBackupError(
      "INVALID_SCHEMA",
      `Unsupported backup format (expected "${BACKUP_BUNDLE_FORMAT}").`,
    );
  }
  if (raw.version !== BACKUP_BUNDLE_VERSION) {
    throw new WorkspaceBackupError(
      "INVALID_SCHEMA",
      `Unsupported backup version "${
        String(raw.version)
      }" (supported: v${BACKUP_BUNDLE_VERSION}).`,
    );
  }
  if (raw.kdf !== BACKUP_KDF) {
    throw new WorkspaceBackupError(
      "INVALID_SCHEMA",
      `Unsupported KDF "${String(raw.kdf)}" (expected "${BACKUP_KDF}").`,
    );
  }
  const iterations = raw.iterations;
  if (
    typeof iterations !== "number" || !Number.isInteger(iterations) ||
    iterations < MIN_ALLOWED_ITERATIONS || iterations > MAX_ALLOWED_ITERATIONS
  ) {
    throw new WorkspaceBackupError(
      "INVALID_SCHEMA",
      "Invalid PBKDF2 iteration count in backup bundle.",
    );
  }
  if (typeof raw.createdAt !== "string" || !raw.createdAt) {
    throw new WorkspaceBackupError(
      "INVALID_SCHEMA",
      "Missing createdAt timestamp in backup bundle.",
    );
  }
  if (!isPlainObject(raw.summary)) {
    throw new WorkspaceBackupError(
      "INVALID_SCHEMA",
      "Missing summary metadata in backup bundle.",
    );
  }
  const itemCount = raw.summary.itemCount;
  const rawCategories = raw.summary.categories;
  if (
    typeof itemCount !== "number" || !Number.isInteger(itemCount) ||
    itemCount < 0 || !Array.isArray(rawCategories)
  ) {
    throw new WorkspaceBackupError(
      "INVALID_SCHEMA",
      "Invalid summary metadata in backup bundle.",
    );
  }
  const validCatSet = new Set<string>(ALL_CATEGORY_IDS);
  const categories = rawCategories.filter(
    (c): c is BackupCategory => typeof c === "string" && validCatSet.has(c),
  );

  const salt = base64ToBytes(raw.saltB64 as string);
  const iv = base64ToBytes(raw.ivB64 as string);
  const ciphertext = base64ToBytes(raw.ciphertextB64 as string);
  if (salt.byteLength !== SALT_BYTES) {
    throw new WorkspaceBackupError(
      "INVALID_SCHEMA",
      `Invalid salt length (expected ${SALT_BYTES} bytes).`,
    );
  }
  if (iv.byteLength !== IV_BYTES) {
    throw new WorkspaceBackupError(
      "INVALID_SCHEMA",
      `Invalid IV length (expected ${IV_BYTES} bytes).`,
    );
  }
  if (ciphertext.byteLength < GCM_TAG_MIN_BYTES) {
    throw new WorkspaceBackupError(
      "INVALID_SCHEMA",
      "Backup ciphertext is truncated or corrupted.",
    );
  }

  return {
    bundle: {
      format: BACKUP_BUNDLE_FORMAT,
      version: BACKUP_BUNDLE_VERSION,
      kdf: BACKUP_KDF,
      iterations,
      saltB64: raw.saltB64 as string,
      ivB64: raw.ivB64 as string,
      ciphertextB64: raw.ciphertextB64 as string,
      createdAt: raw.createdAt,
      summary: { itemCount, categories },
    },
    salt,
    iv,
    ciphertext,
  };
}

function validateDecryptedPayload(raw: unknown): WorkspaceBackupPayload {
  if (!isPlainObject(raw)) {
    throw new WorkspaceBackupError(
      "INVALID_PAYLOAD",
      "Decrypted backup payload is not an object.",
    );
  }
  if (
    raw.schema !== BACKUP_PAYLOAD_SCHEMA ||
    raw.version !== BACKUP_BUNDLE_VERSION
  ) {
    throw new WorkspaceBackupError(
      "INVALID_PAYLOAD",
      "Decrypted payload has an unrecognized schema or version.",
    );
  }
  if (!Array.isArray(raw.categories) || !isPlainObject(raw.entries)) {
    throw new WorkspaceBackupError(
      "INVALID_PAYLOAD",
      "Decrypted payload is missing categories or entries.",
    );
  }
  const validCatSet = new Set<string>(ALL_CATEGORY_IDS);
  const categories = raw.categories.filter(
    (c): c is BackupCategory => typeof c === "string" && validCatSet.has(c),
  );
  const entries: Partial<Record<BackupCategory, Record<string, string>>> = {};
  for (const [cat, bucket] of Object.entries(raw.entries)) {
    if (!validCatSet.has(cat) || !isPlainObject(bucket)) continue;
    const cleanBucket: Record<string, string> = {};
    for (const [k, v] of Object.entries(bucket)) {
      if (typeof v === "string") cleanBucket[k] = v;
    }
    entries[cat as BackupCategory] = cleanBucket;
  }

  let workspace: WorkspaceBackupPayload["workspace"];
  if (isPlainObject(raw.workspace)) {
    const ws: NonNullable<WorkspaceBackupPayload["workspace"]> = {};
    if (Array.isArray(raw.workspace.sshHosts)) {
      ws.sshHosts = sanitizeSshHosts(
        raw.workspace.sshHosts as BackupSshHost[],
      );
    }
    if (Array.isArray(raw.workspace.browserProfiles)) {
      ws.browserProfiles = sanitizeProfiles(
        raw.workspace.browserProfiles as BackupProfileMeta[],
      );
    }
    if (isPlainObject(raw.workspace.appearance)) {
      ws.appearance = raw.workspace.appearance;
    }
    if (Object.keys(ws).length > 0) workspace = ws;
  }

  return {
    schema: BACKUP_PAYLOAD_SCHEMA,
    version: BACKUP_BUNDLE_VERSION,
    exportedAt: typeof raw.exportedAt === "string"
      ? raw.exportedAt
      : new Date().toISOString(),
    categories,
    entries,
    ...(workspace ? { workspace } : {}),
  };
}

/**
 * Inspect the unencrypted outer header of a `.qutty-backup.json` bundle without decrypting it.
 * Throws `WorkspaceBackupError` if the JSON or schema is invalid.
 */
export function inspectWorkspaceBundleHeader(
  bundleJson: string,
): WorkspaceBundleHeader {
  const { bundle } = parseEncryptedBundle(bundleJson);
  return {
    format: bundle.format,
    version: bundle.version,
    kdf: bundle.kdf,
    iterations: bundle.iterations,
    createdAt: bundle.createdAt,
    summary: bundle.summary,
  };
}

/**
 * Encrypt a `WorkspaceBackupPayload` with AES-256-GCM using a key derived from `passphrase` via
 * PBKDF2-SHA256 (310,000 iterations, random 16-byte salt & 12-byte IV).
 *
 * Returns a portable `.qutty-backup.json` string.
 */
export async function encryptWorkspaceBundle(
  payload: WorkspaceBackupPayload,
  passphrase: string,
): Promise<string> {
  if (!passphrase || passphrase.length === 0) {
    throw new WorkspaceBackupError(
      "EMPTY_PASSPHRASE",
      "Please enter a passphrase to encrypt the workspace backup.",
    );
  }

  const salt = new Uint8Array(new ArrayBuffer(SALT_BYTES));
  const iv = new Uint8Array(new ArrayBuffer(IV_BYTES));
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);

  const key = await deriveAesGcmKey(
    passphrase,
    salt,
    PBKDF2_ITERATIONS,
    "encrypt",
  );
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const cipherBuf = await globalThis.crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: buildAad(PBKDF2_ITERATIONS),
    },
    key,
    plaintext,
  );

  const counts = countPayloadItemsByCategory(payload);
  const itemCount = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const activeCategories = payload.categories.filter((c) => counts[c] > 0);
  const summaryCategories = activeCategories.length > 0
    ? activeCategories
    : [...payload.categories];

  const bundle: EncryptedWorkspaceBundle = {
    format: BACKUP_BUNDLE_FORMAT,
    version: BACKUP_BUNDLE_VERSION,
    kdf: BACKUP_KDF,
    iterations: PBKDF2_ITERATIONS,
    saltB64: bytesToBase64(salt),
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(new Uint8Array(cipherBuf)),
    createdAt: payload.exportedAt || new Date().toISOString(),
    summary: {
      itemCount,
      categories: summaryCategories,
    },
  };

  return JSON.stringify(bundle, null, 2);
}

/**
 * Verify schema, derive the AES-256-GCM key via PBKDF2-SHA256, and decrypt a `.qutty-backup.json`
 * bundle. Throws a clear user-friendly `WorkspaceBackupError` on wrong passphrase or tampered
 * ciphertext.
 */
export async function decryptWorkspaceBundle(
  bundleJson: string,
  passphrase: string,
): Promise<WorkspaceBackupPayload> {
  const { bundle, salt, iv, ciphertext } = parseEncryptedBundle(bundleJson);
  if (!passphrase || passphrase.length === 0) {
    throw new WorkspaceBackupError(
      "EMPTY_PASSPHRASE",
      "Please enter the passphrase to decrypt this backup bundle.",
    );
  }

  const key = await deriveAesGcmKey(
    passphrase,
    salt,
    bundle.iterations,
    "decrypt",
  );

  let plainBuf: ArrayBuffer;
  try {
    plainBuf = await globalThis.crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: buildAad(bundle.iterations),
      },
      key,
      ciphertext,
    );
  } catch {
    throw new WorkspaceBackupError(
      "DECRYPT_FAILED",
      "Unable to decrypt backup bundle: wrong passphrase or the bundle has been modified/corrupted.",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(plainBuf));
  } catch {
    throw new WorkspaceBackupError(
      "INVALID_PAYLOAD",
      "Decrypted backup data is not valid JSON.",
    );
  }
  return validateDecryptedPayload(parsed);
}

// ---------------------------------------------------------------------------------------------
// Restore / Apply Engine (Merge vs Replace)
// ---------------------------------------------------------------------------------------------

function itemIdentity(item: unknown): string {
  if (isPlainObject(item)) {
    if (typeof item.id === "string" && item.id) return `id:${item.id}`;
    if (typeof item.alias === "string" && item.alias) {
      return `alias:${item.alias}`;
    }
    if (typeof item.url === "string" && item.url) return `url:${item.url}`;
    if (typeof item.key === "string" && item.key) return `key:${item.key}`;
  }
  return `json:${JSON.stringify(item)}`;
}

/** Merge two JSON-encoded values preserving existing local entries and adding missing incoming ones. */
function mergeJsonValue(
  existingRaw: string,
  incomingRaw: string,
): { changed: boolean; value: string } {
  if (existingRaw === incomingRaw) {
    return { changed: false, value: existingRaw };
  }
  try {
    const existing: unknown = JSON.parse(existingRaw);
    const incoming: unknown = JSON.parse(incomingRaw);
    if (Array.isArray(existing) && Array.isArray(incoming)) {
      const seen = new Set(existing.map(itemIdentity));
      const additions = incoming.filter((item) => {
        const id = itemIdentity(item);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      if (additions.length === 0) return { changed: false, value: existingRaw };
      return {
        changed: true,
        value: JSON.stringify([...existing, ...additions]),
      };
    }
    if (isPlainObject(existing) && isPlainObject(incoming)) {
      let changed = false;
      const merged: Record<string, unknown> = { ...existing };
      for (const [k, v] of Object.entries(incoming)) {
        if (!(k in merged)) {
          merged[k] = v;
          changed = true;
        }
      }
      return changed
        ? { changed: true, value: JSON.stringify(merged) }
        : { changed: false, value: existingRaw };
    }
  } catch {
    // Non-JSON scalar: preserve existing value in merge mode.
  }
  return { changed: false, value: existingRaw };
}

function writeKeyWithMode(
  storage: BackupStorage,
  key: string,
  incomingValue: string,
  mode: "merge" | "replace",
  restoredKeys: string[],
  skippedKeys: string[],
): void {
  const existing = storage.getItem(key);
  if (mode === "replace" || existing === null) {
    storage.setItem(key, incomingValue);
    restoredKeys.push(key);
    return;
  }
  const merged = mergeJsonValue(existing, incomingValue);
  if (merged.changed) {
    storage.setItem(key, merged.value);
    restoredKeys.push(key);
  } else {
    skippedKeys.push(key);
  }
}

function applyAppearanceFallback(
  storage: BackupStorage,
  appearance: Record<string, unknown>,
  mode: "merge" | "replace",
  restoredKeys: string[],
  skippedKeys: string[],
): void {
  const rawExisting = storage.getItem(SETTINGS_STORAGE_KEY);
  let base: Record<string, unknown> = {};
  if (rawExisting) {
    try {
      const parsed: unknown = JSON.parse(rawExisting);
      if (isPlainObject(parsed)) base = { ...parsed };
    } catch { /* start fresh */ }
  }
  let changed = false;
  for (const [k, v] of Object.entries(appearance)) {
    if (mode === "replace" || !(k in base)) {
      if (JSON.stringify(base[k]) !== JSON.stringify(v)) {
        base[k] = v;
        changed = true;
      }
    }
  }
  if (changed) {
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(base));
    if (!restoredKeys.includes(SETTINGS_STORAGE_KEY)) {
      restoredKeys.push(SETTINGS_STORAGE_KEY);
    }
  } else if (!skippedKeys.includes(SETTINGS_STORAGE_KEY)) {
    skippedKeys.push(SETTINGS_STORAGE_KEY);
  }
}

/**
 * Restore selected categories from a decrypted `WorkspaceBackupPayload` into `storage`.
 *
 * - `"replace"` clears existing storage keys for the selected categories before writing.
 * - `"merge"` preserves existing local data and merges/adds missing keys and list entries.
 */
export function applyWorkspaceBackupPayload(
  storage: BackupStorage,
  payload: WorkspaceBackupPayload,
  opts: ApplyBackupOptions,
): ApplyBackupResult {
  const includeSecrets = opts.includeSecrets === true;
  const requested = opts.categories
    ? new Set<BackupCategory>(opts.categories)
    : new Set<BackupCategory>(payload.categories);

  const restoredKeys: string[] = [];
  const skippedKeys: string[] = [];

  if (opts.mode === "replace") {
    for (const key of listStorageKeys(storage)) {
      if (!includeSecrets && isSensitiveKey(key)) continue;
      const cat = classifyStorageKey(key);
      if (cat && requested.has(cat)) {
        storage.removeItem(key);
      }
    }
  }

  for (const cat of ALL_CATEGORY_IDS) {
    const bucket = payload.entries[cat];
    if (!bucket) continue;
    for (const [key, value] of Object.entries(bucket)) {
      if (!requested.has(cat)) {
        skippedKeys.push(key);
        continue;
      }
      if (!includeSecrets && isSensitiveKey(key)) {
        skippedKeys.push(key);
        continue;
      }
      writeKeyWithMode(
        storage,
        key,
        value,
        opts.mode,
        restoredKeys,
        skippedKeys,
      );
    }
  }

  // Restore workspace-level metadata snapshots when their category is selected.
  if (
    requested.has("ssh") &&
    payload.workspace?.sshHosts &&
    payload.workspace.sshHosts.length > 0 &&
    !payload.entries.ssh?.[SSH_IMPORTED_HOSTS_KEY]
  ) {
    writeKeyWithMode(
      storage,
      SSH_IMPORTED_HOSTS_KEY,
      JSON.stringify(payload.workspace.sshHosts),
      opts.mode,
      restoredKeys,
      skippedKeys,
    );
  }

  if (
    requested.has("profiles") &&
    payload.workspace?.browserProfiles &&
    payload.workspace.browserProfiles.length > 0 &&
    !payload.entries.profiles?.[PROFILES_META_KEY]
  ) {
    writeKeyWithMode(
      storage,
      PROFILES_META_KEY,
      JSON.stringify(payload.workspace.browserProfiles),
      opts.mode,
      restoredKeys,
      skippedKeys,
    );
  }

  if (
    requested.has("appearance") &&
    !requested.has("settings") &&
    payload.workspace?.appearance &&
    Object.keys(payload.workspace.appearance).length > 0
  ) {
    applyAppearanceFallback(
      storage,
      payload.workspace.appearance,
      opts.mode,
      restoredKeys,
      skippedKeys,
    );
  }

  return { restoredKeys, skippedKeys };
}

// ---------------------------------------------------------------------------------------------
// Passphrase strength indicator
// ---------------------------------------------------------------------------------------------

/** Evaluate passphrase strength for the Export UI meter. */
export function evaluatePassphraseStrength(
  passphrase: string,
): PassphraseStrength {
  if (!passphrase) {
    return {
      score: 0,
      label: "Empty",
      hint: "Enter a passphrase (12+ characters recommended)",
    };
  }
  let points = 0;
  if (passphrase.length >= 8) points += 1;
  if (passphrase.length >= 12) points += 1;
  if (passphrase.length >= 16) points += 1;
  const classes = [
    /[a-z]/.test(passphrase),
    /[A-Z]/.test(passphrase),
    /[0-9]/.test(passphrase),
    /[^a-zA-Z0-9]/.test(passphrase),
  ].filter(Boolean).length;
  if (classes >= 2) points += 1;
  if (classes >= 3) points += 1;

  if (passphrase.length < 8 || points <= 1) {
    return {
      score: 1,
      label: "Weak",
      hint: "Use at least 12 characters with mixed case, numbers, or symbols",
    };
  }
  if (points === 2) {
    return {
      score: 2,
      label: "Fair",
      hint: "Add length or symbols to strengthen encryption",
    };
  }
  if (points <= 4) {
    return {
      score: 3,
      label: "Good",
      hint: "Solid passphrase for AES-256-GCM + PBKDF2-SHA256",
    };
  }
  return {
    score: 4,
    label: "Strong",
    hint: "Strong passphrase (310,000 PBKDF2-SHA256 iterations)",
  };
}
