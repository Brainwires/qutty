import { assertEquals, assertNotEquals, assertRejects } from "@std/assert";
import {
  applyWorkspaceBackupPayload,
  BACKUP_BUNDLE_FORMAT,
  BACKUP_BUNDLE_VERSION,
  BACKUP_KDF,
  type BackupStorage,
  collectWorkspaceBackupPayload,
  countPayloadItemsByCategory,
  decryptWorkspaceBundle,
  encryptWorkspaceBundle,
  evaluatePassphraseStrength,
  inspectWorkspaceBundleHeader,
  PBKDF2_ITERATIONS,
  PROFILES_META_KEY,
  SSH_IMPORTED_HOSTS_KEY,
  WorkspaceBackupError,
} from "../lib/workspace/backup.ts";
import {
  aggregateResourceTelemetry,
  HUD_STORAGE_KEY,
  loadHudEnabled,
  saveHudEnabled,
  telemetryLevel,
} from "../lib/workspace/telemetry.ts";
import { SETTINGS_STORAGE_KEY } from "../lib/workspace/store.ts";

class MemoryStorage implements BackupStorage {
  #map = new Map<string, string>();

  constructor(initial: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(initial)) {
      this.#map.set(k, v);
    }
  }

  get length(): number {
    return this.#map.size;
  }

  key(index: number): string | null {
    return [...this.#map.keys()][index] ?? null;
  }

  getItem(key: string): string | null {
    return this.#map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.#map.set(key, value);
  }

  removeItem(key: string): void {
    this.#map.delete(key);
  }
}

Deno.test("collectWorkspaceBackupPayload gathers all categories and strips secrets/ephemeral keys by default", () => {
  const storage = new MemoryStorage({
    [SETTINGS_STORAGE_KEY]: JSON.stringify({
      theme: "tokyo-night",
      themeAuto: false,
      skin: { id: "glass" },
      fontSize: 14,
      apiKey: "sk-live-secret-do-not-export",
    }),
    "qutty.plugins.v1": JSON.stringify([{ id: "git-helper", enabled: true }]),
    "qutty.workspace.main.v1": JSON.stringify({
      layout: { pattern: "grid" },
      previousPattern: null,
    }),
    "qutty.bookmarks.v1": JSON.stringify([
      { id: "b1", title: "Qutty", url: "https://qutty.org" },
    ]),
    "qutty.ssh.groups.v1": JSON.stringify([{ id: "prod", label: "Prod" }]),
    "qutty.agentPrompts.saved.v1": JSON.stringify(["Review PR diff"]),
    "qutty.user-keybinds.v1": JSON.stringify([{
      id: "kb1",
      key: "mod+shift+b",
    }]),
    "qutty.terminal-shader.v1": JSON.stringify({ preset: "crt" }),
    "qutty.web.addresses.v1": JSON.stringify([{ id: "addr1", city: "Austin" }]),
    // Ephemeral & sensitive keys that must be excluded by default:
    "qutty.profiles.changed": "1734321000000",
    "qutty.history.v1": JSON.stringify([{ url: "https://private.example" }]),
    "qutty.auth.token": "bearer-xyz",
    "password.entry-1": "super-secret",
  });

  const payload = collectWorkspaceBackupPayload(storage, {
    now: "2026-12-16T00:00:00.000Z",
    sshHosts: [{ alias: "prod-web", hostName: "10.0.0.10", user: "ops" }],
    browserProfiles: [{ id: "work", name: "Work", color: "#58a6ff" }],
  });

  assertEquals(payload.schema, "qutty-workspace-payload");
  assertEquals(payload.version, 1);
  assertEquals(payload.exportedAt, "2026-12-16T00:00:00.000Z");

  // Secrets stripped from JSON and sensitive/ephemeral keys omitted.
  const exportedSettings = JSON.parse(
    payload.entries.settings![SETTINGS_STORAGE_KEY],
  );
  assertEquals(exportedSettings.theme, "tokyo-night");
  assertEquals("apiKey" in exportedSettings, false);
  assertEquals(payload.entries.settings?.["qutty.auth.token"], undefined);
  assertEquals(payload.entries.profiles?.["qutty.profiles.changed"], undefined);
  assertEquals(payload.entries.bookmarks?.["qutty.history.v1"], undefined);

  // All expected categories collected.
  assertEquals(
    payload.entries.layouts?.["qutty.workspace.main.v1"] !== undefined,
    true,
  );
  assertEquals(
    payload.entries.bookmarks?.["qutty.bookmarks.v1"] !== undefined,
    true,
  );
  assertEquals(
    payload.entries.ssh?.["qutty.ssh.groups.v1"] !== undefined,
    true,
  );
  assertEquals(payload.workspace?.sshHosts?.length, 1);
  assertEquals(
    payload.entries.prompts?.["qutty.agentPrompts.saved.v1"] !== undefined,
    true,
  );
  assertEquals(
    payload.entries.keybinds?.["qutty.user-keybinds.v1"] !== undefined,
    true,
  );
  assertEquals(
    payload.entries.appearance?.["qutty.terminal-shader.v1"] !== undefined,
    true,
  );
  assertEquals(payload.workspace?.appearance?.theme, "tokyo-night");
  assertEquals(payload.workspace?.browserProfiles?.length, 1);

  const counts = countPayloadItemsByCategory(payload);
  assertEquals(counts.settings, 2);
  assertEquals(counts.layouts, 1);
  assertEquals(counts.bookmarks, 1);
  assertEquals(counts.ssh, 2);
  assertEquals(counts.prompts, 1);
  assertEquals(counts.keybinds, 1);
  assertEquals(counts.appearance, 2);
  assertEquals(counts.profiles, 2);

  // Opt-in includeSecrets preserves sensitive keys & nested secret fields.
  const withSecrets = collectWorkspaceBackupPayload(storage, {
    includeSecrets: true,
    categories: ["settings"],
  });
  const settingsWithSecrets = JSON.parse(
    withSecrets.entries.settings![SETTINGS_STORAGE_KEY],
  );
  assertEquals(settingsWithSecrets.apiKey, "sk-live-secret-do-not-export");
  assertEquals(
    withSecrets.entries.settings?.["qutty.auth.token"],
    "bearer-xyz",
  );
});

Deno.test("encryptWorkspaceBundle & decryptWorkspaceBundle round-trip with random salt/IV", async () => {
  const storage = new MemoryStorage({
    [SETTINGS_STORAGE_KEY]: JSON.stringify({ theme: "nord", fontSize: 15 }),
    "qutty.bookmarks.v1": JSON.stringify([
      { id: "1", title: "Docs", url: "https://docs.example" },
    ]),
    "qutty.user-keybinds.v1": JSON.stringify([{
      id: "k1",
      chord: "ctrl+a b",
    }]),
  });

  const payload = collectWorkspaceBackupPayload(storage, {
    categories: ["settings", "bookmarks", "keybinds"],
    now: "2026-12-16T04:00:00.000Z",
  });

  const pass = "correct-horse-battery-staple-99!";
  const bundleA = await encryptWorkspaceBundle(payload, pass);
  const bundleB = await encryptWorkspaceBundle(payload, pass);

  const parsedA = JSON.parse(bundleA);
  const parsedB = JSON.parse(bundleB);

  assertEquals(parsedA.format, BACKUP_BUNDLE_FORMAT);
  assertEquals(parsedA.version, BACKUP_BUNDLE_VERSION);
  assertEquals(parsedA.kdf, BACKUP_KDF);
  assertEquals(parsedA.iterations, PBKDF2_ITERATIONS);
  assertEquals(parsedA.createdAt, "2026-12-16T04:00:00.000Z");
  assertEquals(parsedA.summary.itemCount, 3);
  assertEquals(parsedA.summary.categories, [
    "settings",
    "bookmarks",
    "keybinds",
  ]);

  // Fresh random 16-byte salt and 12-byte IV on every export.
  assertNotEquals(parsedA.saltB64, parsedB.saltB64);
  assertNotEquals(parsedA.ivB64, parsedB.ivB64);
  assertNotEquals(parsedA.ciphertextB64, parsedB.ciphertextB64);
  assertEquals(atob(parsedA.saltB64).length, 16);
  assertEquals(atob(parsedA.ivB64).length, 12);

  // Header inspection works without decrypting.
  const header = inspectWorkspaceBundleHeader(bundleA);
  assertEquals(header.format, "qutty-backup");
  assertEquals(header.summary.itemCount, 3);

  // Round-trip decryption matches original payload.
  const decrypted = await decryptWorkspaceBundle(bundleA, pass);
  assertEquals(decrypted, payload);
});

Deno.test("decryptWorkspaceBundle rejects wrong passphrase and tampered ciphertext", async () => {
  const storage = new MemoryStorage({
    [SETTINGS_STORAGE_KEY]: JSON.stringify({ theme: "dracula" }),
  });
  const payload = collectWorkspaceBackupPayload(storage, {
    categories: ["settings"],
    now: "2026-12-16T04:10:00.000Z",
  });
  const bundleJson = await encryptWorkspaceBundle(payload, "my-secret-pass");

  // Wrong passphrase -> clear WorkspaceBackupError.
  const wrongErr = await assertRejects(
    () => decryptWorkspaceBundle(bundleJson, "wrong-passphrase"),
    WorkspaceBackupError,
    "wrong passphrase",
  );
  assertEquals(wrongErr.code, "DECRYPT_FAILED");

  // Empty passphrase -> clear error.
  const emptyErr = await assertRejects(
    () => decryptWorkspaceBundle(bundleJson, ""),
    WorkspaceBackupError,
  );
  assertEquals(emptyErr.code, "EMPTY_PASSPHRASE");

  // Tampered ciphertext byte -> AES-GCM authentication tag failure.
  const tampered = JSON.parse(bundleJson);
  const rawCipher = atob(tampered.ciphertextB64);
  const bytes = Uint8Array.from(rawCipher, (c) => c.charCodeAt(0));
  bytes[bytes.length - 1] ^= 0xff;
  tampered.ciphertextB64 = btoa(String.fromCharCode(...bytes));

  const tamperErr = await assertRejects(
    () => decryptWorkspaceBundle(JSON.stringify(tampered), "my-secret-pass"),
    WorkspaceBackupError,
    "modified/corrupted",
  );
  assertEquals(tamperErr.code, "DECRYPT_FAILED");

  // Tampered header (iterations changed) -> AAD verification failure.
  const tamperedHeader = JSON.parse(bundleJson);
  tamperedHeader.iterations = 310_001;
  const aadErr = await assertRejects(
    () =>
      decryptWorkspaceBundle(JSON.stringify(tamperedHeader), "my-secret-pass"),
    WorkspaceBackupError,
  );
  assertEquals(aadErr.code, "DECRYPT_FAILED");
});

Deno.test("applyWorkspaceBackupPayload handles merge vs replace restoration cleanly", () => {
  const sourceStorage = new MemoryStorage({
    [SETTINGS_STORAGE_KEY]: JSON.stringify({
      theme: "tokyo-night",
      fontSize: 16,
      lineHeight: 1.4,
    }),
    "qutty.bookmarks.v1": JSON.stringify([
      { id: "b1", title: "Existing", url: "https://a.example" },
      { id: "b2", title: "From Backup", url: "https://b.example" },
    ]),
    "qutty.user-keybinds.v1": JSON.stringify([{ id: "kb-backup", key: "f9" }]),
    "qutty.terminal-shader.v1": JSON.stringify({ preset: "scanlines" }),
  });

  const payload = collectWorkspaceBackupPayload(sourceStorage, {
    sshHosts: [{ alias: "bastion", hostName: "192.0.2.10", user: "admin" }],
    browserProfiles: [{ id: "dev", name: "Dev" }],
  });

  // --- Merge mode ---
  const targetMerge = new MemoryStorage({
    [SETTINGS_STORAGE_KEY]: JSON.stringify({
      theme: "local-theme",
      fontSize: 13,
    }),
    "qutty.bookmarks.v1": JSON.stringify([
      { id: "b1", title: "Existing Local", url: "https://a.example" },
    ]),
    "qutty.workspace.local-only.v1": JSON.stringify({
      layout: { pattern: "tall" },
    }),
  });

  const mergeRes = applyWorkspaceBackupPayload(targetMerge, payload, {
    mode: "merge",
    categories: ["settings", "bookmarks", "ssh", "profiles"],
  });

  // Settings merged: local theme & fontSize preserved, missing lineHeight added.
  const mergedSettings = JSON.parse(targetMerge.getItem(SETTINGS_STORAGE_KEY)!);
  assertEquals(mergedSettings.theme, "local-theme");
  assertEquals(mergedSettings.fontSize, 13);
  assertEquals(mergedSettings.lineHeight, 1.4);

  // Bookmarks merged: existing b1 preserved, new b2 appended.
  const mergedBookmarks = JSON.parse(
    targetMerge.getItem("qutty.bookmarks.v1")!,
  );
  assertEquals(mergedBookmarks.length, 2);
  assertEquals(mergedBookmarks[0].title, "Existing Local");
  assertEquals(mergedBookmarks[1].id, "b2");

  // Unselected categories skipped; local-only layout untouched.
  assertEquals(
    mergeRes.skippedKeys.includes("qutty.user-keybinds.v1"),
    true,
  );
  assertEquals(
    targetMerge.getItem("qutty.workspace.local-only.v1") !== null,
    true,
  );
  assertEquals(
    mergeRes.restoredKeys.includes(SSH_IMPORTED_HOSTS_KEY),
    true,
  );
  assertEquals(
    mergeRes.restoredKeys.includes(PROFILES_META_KEY),
    true,
  );

  // Second identical merge skips already-present keys.
  const repeatMerge = applyWorkspaceBackupPayload(targetMerge, payload, {
    mode: "merge",
    categories: ["settings", "bookmarks", "ssh", "profiles"],
  });
  assertEquals(repeatMerge.restoredKeys.length, 0);
  assertEquals(repeatMerge.skippedKeys.includes(SETTINGS_STORAGE_KEY), true);

  // --- Replace mode ---
  const targetReplace = new MemoryStorage({
    [SETTINGS_STORAGE_KEY]: JSON.stringify({ theme: "old-theme", extra: true }),
    "qutty.plugins.v1": JSON.stringify([{ id: "stale-plugin" }]),
    "qutty.bookmarks.v1": JSON.stringify([{ id: "keep-me", url: "https://k" }]),
  });

  const replaceRes = applyWorkspaceBackupPayload(targetReplace, payload, {
    mode: "replace",
    categories: ["settings"],
  });

  // Settings replaced cleanly; stale plugin key in `settings` category removed; bookmarks untouched.
  const replacedSettings = JSON.parse(
    targetReplace.getItem(SETTINGS_STORAGE_KEY)!,
  );
  assertEquals(replacedSettings.theme, "tokyo-night");
  assertEquals("extra" in replacedSettings, false);
  assertEquals(targetReplace.getItem("qutty.plugins.v1"), null);
  assertEquals(targetReplace.getItem("qutty.bookmarks.v1") !== null, true);
  assertEquals(replaceRes.restoredKeys, [SETTINGS_STORAGE_KEY]);

  // Appearance-only restore patches theme fields into settings without replacing unrelated fields.
  const appearanceOnly = new MemoryStorage({
    [SETTINGS_STORAGE_KEY]: JSON.stringify({
      theme: "old",
      barPosition: "top",
    }),
  });
  const appRes = applyWorkspaceBackupPayload(appearanceOnly, payload, {
    mode: "replace",
    categories: ["appearance"],
  });
  const patched = JSON.parse(appearanceOnly.getItem(SETTINGS_STORAGE_KEY)!);
  assertEquals(patched.theme, "tokyo-night");
  assertEquals(patched.barPosition, "top");
  assertEquals(appRes.restoredKeys.includes("qutty.terminal-shader.v1"), true);
});

Deno.test("evaluatePassphraseStrength scores empty, weak, fair, good, and strong", () => {
  assertEquals(evaluatePassphraseStrength("").score, 0);
  assertEquals(evaluatePassphraseStrength("abc").score, 1);
  assertEquals(evaluatePassphraseStrength("abcdefgh").score, 1);
  assertEquals(evaluatePassphraseStrength("Abcdefgh").score, 2);
  assertEquals(evaluatePassphraseStrength("Abcdefgh1234").score, 3);
  assertEquals(evaluatePassphraseStrength("Correct-Horse-99!Battery").score, 4);
});

Deno.test("resource telemetry aggregation & HUD persistence helpers", () => {
  const storage = new MemoryStorage();
  assertEquals(loadHudEnabled(storage), false);
  saveHudEnabled(true, storage);
  assertEquals(storage.getItem(HUD_STORAGE_KEY), "1");
  assertEquals(loadHudEnabled(storage), true);
  saveHudEnabled(false, storage);
  assertEquals(loadHudEnabled(storage), false);

  assertEquals(telemetryLevel(null), "none");
  assertEquals(telemetryLevel(42), "calm");
  assertEquals(telemetryLevel(65), "busy");
  assertEquals(telemetryLevel(91), "hot");

  const snap = aggregateResourceTelemetry({
    stats: { cpu: 41.6, mem: 68.2, gpu: 88.9 },
    terminals: [
      { id: "t1", exited: false },
      { id: "t2", exited: false },
      { id: "t3", exited: true },
      {
        id: "w1",
        exited: false,
        web: { url: "https://a.test", title: "A" } as never,
      },
      {
        id: "w2",
        exited: false,
        web: { url: "https://b.test", title: "B" } as never,
      },
      { id: "c1", exited: false, chat: { cwd: "/repo" } },
      { id: "c2", exited: false, chat: { cwd: "/repo" } },
      { id: "c3", exited: false, chat: { cwd: "/repo" } },
      { id: "e1", exited: false, editor: { mode: "code" } as never },
      { id: "s1", exited: false, scm: { root: "/repo" } as never },
      { id: "r1", exited: false, vnc: { host: "10.0.0.1" } as never },
      { id: "r2", exited: false, rdp: { host: "10.0.0.2" } as never },
      { id: "f1", exited: false, fleet: {} as never },
    ],
    agentSummaries: [
      { id: "c1", group: "working" },
      { id: "c2", group: "needs" },
      { id: "c3", group: "idle" },
    ],
    webProcesses: [
      {
        tileId: "w1",
        isolated: true,
        processInfo: { memoryBytes: 120 * 1024 * 1024 },
      },
      {
        tileId: "w2",
        isolated: true,
        processInfo: { memoryBytes: 85 * 1024 * 1024 },
      },
    ],
  });

  assertEquals(snap.cpu, 42);
  assertEquals(snap.mem, 68);
  assertEquals(snap.gpu, 89);
  assertEquals(snap.totalTiles, 13);
  assertEquals(snap.ptyActive, 2);
  assertEquals(snap.ptyTotal, 3);
  assertEquals(snap.webCount, 2);
  assertEquals(snap.webIsolatedCount, 2);
  assertEquals(snap.webMemoryBytes, 205 * 1024 * 1024);
  assertEquals(snap.codingTotal, 3);
  assertEquals(snap.codingRunning, 1);
  assertEquals(snap.codingIdle, 2);
  assertEquals(snap.codingAttention, 1);
  assertEquals(snap.editorCount, 1);
  assertEquals(snap.scmCount, 1);
  assertEquals(snap.remoteCount, 2);
  assertEquals(snap.fleetCount, 1);
});
