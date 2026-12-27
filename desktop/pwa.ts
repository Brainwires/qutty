// Qutty's Installed PWAs / Web Apps, the desktop side: a desktop extension (`pwa`) beside
// `downloads`, `passkeys`, and `passwords`.
//
// - Persists installed PWAs in `pwas.json` inside `host.appSupportDir` (written atomically via
//   libc FFI so packaged builds need no `--allow-write`).
// - Creates real native OS application shortcuts so installed web apps appear in Spotlight,
//   Launchpad, the macOS Dock, Linux app launchers, and Windows Start Menu:
//   - macOS: `~/Applications/Qutty Apps/<Name>.app` (`Contents/Info.plist`,
//     `Contents/Resources/AppIcon.icns` built via `sips` + `iconutil`, and executable
//     `Contents/MacOS/launch` that triggers the running Qutty instance or opens `Qutty.app`).
//   - Linux: `~/.local/share/applications/qutty-pwa-<id>.desktop` + PNG icon in
//     `~/.local/share/icons/hicolor/256x256/apps/`.
//   - Windows: `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Qutty Apps\<Name>.lnk` + `.ico`
//     (pure PNG-in-ICO container).
// - Launches each installed PWA in its own standalone Qutty window (`/pwa?id=<id>`, keyed
//   `pwa:<id>` so relaunching focuses the existing window) sharing the user's Qutty browser
//   profile cookies/logins/passkeys.
// - Watches `~/.config/qutty/pwa-launch.json` so clicking a macOS `.app` shim while Qutty is
//   already running opens/focuses the standalone PWA window instantaneously.

import { defineDesktopExtension } from "denext/desktop";
import { ensureDir, unlinkPath, writeFileAtomic } from "./libc.ts";
import { helperRunner } from "./ollama.ts";
import { defaultQuttyConfigDir } from "./rag.ts";
import { emptyInput, type Issue, objectSchema, str } from "./schema.ts";
import { openOrFocusPwaWindow } from "./windows.ts";
import { joinLike } from "../lib/os-path.ts";
import {
  buildLinuxPwaDesktopEntry,
  buildMacPwaInfoPlist,
  buildMacPwaLauncherScript,
  cleanPwaName,
  decodePngDataUrl,
  type InstalledPwa,
  isValidPwaId,
  PWA_LAUNCH_ARG_PREFIX,
  pwaIdFromScope,
  type PwaInstallRequest,
  resolvePwaScope,
  safePwaFilename,
  sanitizeInstalledPwa,
  sanitizePwaColor,
  sanitizePwaDisplay,
  sanitizePwaIconDataUrl,
  sortInstalledPwas,
  wrapPngAsIco,
} from "../lib/web/pwa.ts";
import { parseWebUrl } from "../lib/web/url.ts";

const PWAS_FILE = "pwas.json";
const TRIGGER_FILE = "pwa-launch.json";
const TRIGGER_MAX_AGE_MS = 15_000;
const TRIGGER_POLL_MS = 350;
const enc = new TextEncoder();

interface PwaFileData {
  version: 1;
  apps: InstalledPwa[];
}

function defaultHomeDir(): string {
  return Deno.env.get("HOME") || Deno.env.get("USERPROFILE") || ".";
}

/** Platform folder where Qutty creates user-visible PWA shortcuts. */
export function pwaAppsDir(
  os: string = Deno.build.os,
  home: string = defaultHomeDir(),
): string {
  if (os === "darwin") return joinLike(home, "Applications", "Qutty Apps");
  if (os === "windows") {
    const appData = Deno.env.get("APPDATA") ||
      joinLike(home, "AppData", "Roaming");
    return joinLike(
      appData,
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs",
      "Qutty Apps",
    );
  }
  const xdg = Deno.env.get("XDG_DATA_HOME") ||
    joinLike(home, ".local", "share");
  return joinLike(xdg, "applications");
}

/** Path to the atomic trigger file poked by macOS `.app` shims when launching a PWA. */
export function pwaLaunchTriggerPath(
  configDir: string = defaultQuttyConfigDir(),
): string {
  return joinLike(configDir, TRIGGER_FILE);
}

/** Resolve the installed macOS `Qutty.app` path from `Deno.execPath()` when running packaged. */
function detectMacQuttyAppPath(): string {
  const exec = Deno.execPath().replaceAll("\\", "/");
  const idx = exec.indexOf(".app/Contents/MacOS/");
  if (idx > 0) return exec.slice(0, idx + 4);
  return "/Applications/Qutty.app";
}

/** Build a macOS `.icns` file from raw PNG bytes using `/usr/bin/sips` and `/usr/bin/iconutil`. */
async function buildMacIcns(
  pngBytes: Uint8Array,
  destIcnsPath: string,
  scratchBase: string,
): Promise<boolean> {
  const runner = helperRunner();
  const iconsetDir = joinLike(scratchBase, `pwa-${Date.now()}.iconset`);
  const srcPng = joinLike(scratchBase, `pwa-${Date.now()}-src.png`);
  try {
    ensureDir(scratchBase, 0o700);
    ensureDir(iconsetDir, 0o755);
    writeFileAtomic(srcPng, pngBytes, 0o644);
    const sizes: [number, string][] = [
      [16, "icon_16x16.png"],
      [32, "icon_16x16@2x.png"],
      [32, "icon_32x32.png"],
      [64, "icon_32x32@2x.png"],
      [128, "icon_128x128.png"],
      [256, "icon_128x128@2x.png"],
      [256, "icon_256x256.png"],
      [512, "icon_256x256@2x.png"],
    ];
    for (const [sz, name] of sizes) {
      const out = joinLike(iconsetDir, name);
      const r = await runner.run("/usr/bin/sips", [
        "-z",
        String(sz),
        String(sz),
        srcPng,
        "--out",
        out,
      ]);
      if (r.code !== 0) return false;
    }
    const icnsRes = await runner.run("/usr/bin/iconutil", [
      "-c",
      "icns",
      iconsetDir,
      "-o",
      destIcnsPath,
    ]);
    return icnsRes.code === 0;
  } catch {
    return false;
  } finally {
    await runner.run("/bin/rm", ["-rf", iconsetDir, srcPng]).catch(() => {});
  }
}

/** Create a native OS app shortcut for `pwa`; returns its path or `undefined` if skipped/failed. */
async function createOsAppShortcut(
  pwa: InstalledPwa,
  appSupportDir: string | undefined,
): Promise<string | undefined> {
  const os = Deno.build.os;
  const safeName = safePwaFilename(pwa.name);
  const pngBytes = decodePngDataUrl(pwa.iconDataUrl);

  if (os === "darwin") {
    const appsDir = pwaAppsDir("darwin");
    const bundleDir = joinLike(appsDir, `${safeName}.app`);
    const contentsDir = joinLike(bundleDir, "Contents");
    const macosDir = joinLike(contentsDir, "MacOS");
    const resourcesDir = joinLike(contentsDir, "Resources");
    ensureDir(appsDir, 0o755);
    ensureDir(bundleDir, 0o755);
    ensureDir(contentsDir, 0o755);
    ensureDir(macosDir, 0o755);
    ensureDir(resourcesDir, 0o755);

    const plist = buildMacPwaInfoPlist(pwa);
    writeFileAtomic(
      joinLike(contentsDir, "Info.plist"),
      enc.encode(plist),
      0o644,
    );

    const quttyApp = detectMacQuttyAppPath();
    const launchScript = buildMacPwaLauncherScript(
      pwa,
      quttyApp,
      pwaLaunchTriggerPath(),
    );
    writeFileAtomic(
      joinLike(macosDir, "launch"),
      enc.encode(launchScript),
      0o755,
    );

    const destIcns = joinLike(resourcesDir, "AppIcon.icns");
    let iconWritten = false;
    if (pngBytes) {
      const scratch = joinLike(
        appSupportDir || defaultQuttyConfigDir(),
        "pwa-tmp",
      );
      iconWritten = await buildMacIcns(pngBytes, destIcns, scratch);
    }
    if (!iconWritten) {
      // Fall back to Qutty's own AppIcon.icns so the .app always has a crisp icon.
      try {
        const fallbackIcns = await Deno.readFile(
          joinLike(quttyApp, "Contents", "Resources", "AppIcon.icns"),
        );
        writeFileAtomic(destIcns, fallbackIcns, 0o644);
      } catch {
        // Ignore in dev mode if packaged AppIcon.icns is absent.
      }
    }
    // Touch the bundle so Finder / LaunchServices refreshes its icon immediately.
    await helperRunner().run("/usr/bin/touch", [bundleDir]).catch(() => {});
    return bundleDir;
  }

  if (os === "linux") {
    const appsDir = pwaAppsDir("linux");
    const xdg = Deno.env.get("XDG_DATA_HOME") ||
      joinLike(defaultHomeDir(), ".local", "share");
    const iconsDir = joinLike(xdg, "icons", "hicolor", "256x256", "apps");
    ensureDir(appsDir, 0o755);
    let iconPath: string | undefined;
    if (pngBytes) {
      ensureDir(iconsDir, 0o755);
      iconPath = joinLike(iconsDir, `qutty-pwa-${pwa.id}.png`);
      writeFileAtomic(iconPath, pngBytes, 0o644);
    }
    const desktopPath = joinLike(appsDir, `qutty-pwa-${pwa.id}.desktop`);
    const content = buildLinuxPwaDesktopEntry(pwa, Deno.execPath(), iconPath);
    writeFileAtomic(desktopPath, enc.encode(content), 0o755);
    return desktopPath;
  }

  if (os === "windows") {
    const appsDir = pwaAppsDir("windows");
    ensureDir(appsDir, 0o755);
    let iconPath: string | undefined;
    if (pngBytes && appSupportDir) {
      const ico = wrapPngAsIco(pngBytes);
      if (ico) {
        const iconsDir = joinLike(appSupportDir, "pwa-icons");
        ensureDir(iconsDir, 0o755);
        iconPath = joinLike(iconsDir, `${pwa.id}.ico`);
        writeFileAtomic(iconPath, ico, 0o644);
      }
    }
    const lnkPath = joinLike(appsDir, `${safeName}.lnk`);
    const psEscape = (s: string) => s.replaceAll("'", "''");
    const ps = [
      "$ws = New-Object -ComObject WScript.Shell;",
      `$s = $ws.CreateShortcut('${psEscape(lnkPath)}');`,
      `$s.TargetPath = '${psEscape(Deno.execPath())}';`,
      `$s.Arguments = '${psEscape(`${PWA_LAUNCH_ARG_PREFIX}${pwa.id}`)}';`,
      `$s.Description = '${psEscape(pwa.name)}';`,
      ...(iconPath ? [`$s.IconLocation = '${psEscape(iconPath)}';`] : []),
      "$s.Save();",
    ].join(" ");
    await helperRunner().run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      ps,
    ]).catch(() => {});
    return lnkPath;
  }

  return undefined;
}

/** Safely remove an OS app shortcut created by Qutty (strictly bounded to the Qutty Apps dir). */
async function removeOsAppShortcut(
  shortcutPath: string | undefined,
  pwaId: string,
  appSupportDir: string | undefined,
): Promise<void> {
  if (!shortcutPath) return;
  const os = Deno.build.os;
  const expectedDir = pwaAppsDir(os).replaceAll("\\", "/").replace(/\/+$/, "");
  const norm = shortcutPath.replaceAll("\\", "/").replace(/\/+$/, "");
  if (!norm.startsWith(`${expectedDir}/`)) return;

  if (os === "darwin") {
    if (!norm.endsWith(".app")) return;
    await helperRunner().run("/bin/rm", ["-rf", shortcutPath]).catch(() => {});
    return;
  }
  if (os === "linux") {
    try {
      unlinkPath(shortcutPath);
    } catch {
      // Already removed.
    }
    const xdg = Deno.env.get("XDG_DATA_HOME") ||
      joinLike(defaultHomeDir(), ".local", "share");
    const iconPath = joinLike(
      xdg,
      "icons",
      "hicolor",
      "256x256",
      "apps",
      `qutty-pwa-${pwaId}.png`,
    );
    try {
      unlinkPath(iconPath);
    } catch {
      // Ignore if absent.
    }
    return;
  }
  if (os === "windows") {
    try {
      unlinkPath(shortcutPath);
    } catch {
      // Ignore.
    }
    if (appSupportDir) {
      const ico = joinLike(appSupportDir, "pwa-icons", `${pwaId}.ico`);
      try {
        unlinkPath(ico);
      } catch {
        // Ignore.
      }
    }
  }
}

/** Reveal the Qutty Apps folder in the OS file manager. */
async function revealPwaAppsFolder(): Promise<void> {
  const dir = pwaAppsDir();
  ensureDir(dir, 0o755);
  const os = Deno.build.os;
  const runner = helperRunner();
  if (os === "darwin") {
    await runner.run("/usr/bin/open", [dir]).catch(() => {});
  } else if (os === "windows") {
    await runner.run("explorer.exe", [dir]).catch(() => {});
  } else {
    await runner.run("xdg-open", [dir]).catch(() => {});
  }
}

export class PwaService {
  readonly #file: string | undefined;
  readonly #dir: string | undefined;
  readonly #emit: (apps: InstalledPwa[]) => void;
  readonly #openWindow: (pwa: InstalledPwa) => boolean;
  #apps: InstalledPwa[] | null = null;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(opts: {
    appSupportDir: string | undefined;
    emit: (apps: InstalledPwa[]) => void;
    openWindow?: (pwa: InstalledPwa) => boolean;
  }) {
    this.#dir = opts.appSupportDir;
    this.#file = opts.appSupportDir
      ? joinLike(opts.appSupportDir, PWAS_FILE)
      : undefined;
    this.#emit = opts.emit;
    this.#openWindow = opts.openWindow ??
      ((pwa) => openOrFocusPwaWindow(pwa.id, pwa.name));
  }

  async #load(): Promise<InstalledPwa[]> {
    if (this.#apps !== null) return this.#apps;
    if (!this.#file) {
      this.#apps = [];
      return this.#apps;
    }
    try {
      const raw = JSON.parse(await Deno.readTextFile(this.#file)) as
        | Partial<PwaFileData>
        | unknown[];
      const list = Array.isArray(raw)
        ? raw
        : Array.isArray(raw?.apps)
        ? raw.apps
        : [];
      const seen = new Set<string>();
      const apps: InstalledPwa[] = [];
      for (const item of list) {
        const clean = sanitizeInstalledPwa(item);
        if (!clean || seen.has(clean.id)) continue;
        seen.add(clean.id);
        apps.push(clean);
      }
      this.#apps = sortInstalledPwas(apps);
    } catch {
      this.#apps = [];
    }
    return this.#apps;
  }

  #save(apps: InstalledPwa[]): void {
    if (!this.#file || !this.#dir) return;
    ensureDir(this.#dir, 0o755);
    const data: PwaFileData = { version: 1, apps };
    writeFileAtomic(
      this.#file,
      enc.encode(JSON.stringify(data, null, 2)),
      0o600,
    );
  }

  #serial<T>(fn: (apps: InstalledPwa[]) => Promise<T>): Promise<T> {
    const next = this.#queue.then(async () => fn(await this.#load()));
    this.#queue = next.catch(() => undefined);
    return next;
  }

  list(): Promise<InstalledPwa[]> {
    return this.#serial((apps) => Promise.resolve(apps.map((a) => ({ ...a }))));
  }

  get(id: string): Promise<InstalledPwa | null> {
    return this.#serial((apps) => {
      const found = apps.find((a) => a.id === id);
      return Promise.resolve(found ? { ...found } : null);
    });
  }

  install(req: PwaInstallRequest): Promise<InstalledPwa> {
    return this.#serial(async (apps) => {
      const start = parseWebUrl(req.startUrl);
      if (!start) throw new Error("PWA startUrl must be an http(s) URL");
      const scope = resolvePwaScope(start.href, req.scope);
      const id = pwaIdFromScope(scope);
      const now = Date.now();
      const prev = apps.find((a) => a.id === id);
      const themeColor = sanitizePwaColor(req.themeColor);
      const backgroundColor = sanitizePwaColor(req.backgroundColor);
      const iconDataUrl = sanitizePwaIconDataUrl(req.iconDataUrl) ??
        prev?.iconDataUrl;
      const manifestUrl = req.manifestUrl && parseWebUrl(req.manifestUrl)
        ? req.manifestUrl
        : prev?.manifestUrl;
      const entry: InstalledPwa = {
        id,
        name: cleanPwaName(req.name, start.hostname),
        startUrl: start.href,
        scope,
        origin: start.origin,
        host: start.hostname,
        display: sanitizePwaDisplay(req.display),
        ...(themeColor ? { themeColor } : {}),
        ...(backgroundColor ? { backgroundColor } : {}),
        ...(iconDataUrl ? { iconDataUrl } : {}),
        ...(manifestUrl ? { manifestUrl } : {}),
        profile: req.profile?.trim() || prev?.profile || "default",
        ...(prev?.osShortcutPath
          ? { osShortcutPath: prev.osShortcutPath }
          : {}),
        installedAt: prev?.installedAt ?? now,
        lastLaunchedAt: req.openAfterInstall === false
          ? (prev?.lastLaunchedAt ?? null)
          : now,
      };
      if (req.createOsShortcut !== false) {
        if (
          prev?.osShortcutPath &&
          safePwaFilename(prev.name) !== safePwaFilename(entry.name)
        ) {
          await removeOsAppShortcut(prev.osShortcutPath, id, this.#dir);
        }
        const shortcut = await createOsAppShortcut(entry, this.#dir);
        if (shortcut) entry.osShortcutPath = shortcut;
      }
      const next = sortInstalledPwas([
        entry,
        ...apps.filter((a) => a.id !== id),
      ]);
      this.#apps = next;
      this.#save(next);
      this.#emit(next.map((a) => ({ ...a })));
      if (req.openAfterInstall !== false) {
        this.#openWindow(entry);
      }
      return { ...entry };
    });
  }

  uninstall(id: string): Promise<boolean> {
    return this.#serial(async (apps) => {
      const target = apps.find((a) => a.id === id);
      if (!target) return false;
      await removeOsAppShortcut(target.osShortcutPath, id, this.#dir);
      const next = apps.filter((a) => a.id !== id);
      this.#apps = next;
      this.#save(next);
      this.#emit(next.map((a) => ({ ...a })));
      return true;
    });
  }

  launch(id: string): Promise<boolean> {
    return this.#serial((apps) => {
      const target = apps.find((a) => a.id === id);
      if (!target) return Promise.resolve(false);
      target.lastLaunchedAt = Date.now();
      const next = sortInstalledPwas(apps);
      this.#apps = next;
      this.#save(next);
      this.#emit(next.map((a) => ({ ...a })));
      return Promise.resolve(this.#openWindow(target));
    });
  }
}

const SERVICE_KEY = Symbol.for("qutty.pwaService");
const globalPwa = globalThis as Record<symbol, PwaService | undefined>;

/** Launch an installed PWA by id from `desktop.ts` (CLI `--qutty-pwa=<id>` or trigger watcher). */
export async function launchInstalledPwaById(id: string): Promise<boolean> {
  if (!isValidPwaId(id)) return false;
  const svc = globalPwa[SERVICE_KEY];
  if (svc) return await svc.launch(id);
  return openOrFocusPwaWindow(id, "Web App");
}

/**
 * Watch `~/.config/qutty/pwa-launch.json` so clicking an installed macOS `.app` bundle in
 * Spotlight, Launchpad, or the Dock opens/focuses the standalone PWA window even when Qutty is
 * already running.
 */
export function startPwaLaunchWatcher(
  onLaunch: (id: string) => void,
  configDir: string = defaultQuttyConfigDir(),
): () => void {
  const triggerPath = pwaLaunchTriggerPath(configDir);
  let lastSeenAt = 0;
  const check = () => {
    try {
      const raw = Deno.readTextFileSync(triggerPath);
      const parsed = JSON.parse(raw) as { id?: unknown; at?: unknown };
      const at = typeof parsed.at === "number" ? parsed.at : 0;
      if (
        !isValidPwaId(parsed.id) || at <= lastSeenAt ||
        Date.now() - at > TRIGGER_MAX_AGE_MS
      ) {
        return;
      }
      lastSeenAt = at;
      try {
        unlinkPath(triggerPath);
      } catch {
        // Ignore if already consumed.
      }
      onLaunch(parsed.id);
    } catch {
      // No trigger pending.
    }
  };
  check();
  const timer = setInterval(check, TRIGGER_POLL_MS);
  return () => clearInterval(timer);
}

// --- Extension input schemas -----------------------------------------------------------------

const idInput = objectSchema<{ id: string }>((v, issues) => {
  const id = str(v, "id", issues, 64);
  if (id && !isValidPwaId(id)) {
    issues.push({ message: "invalid pwa id", path: ["id"] });
  }
  return { id };
});

const optStr = (
  v: Record<string, unknown>,
  key: string,
  issues: Issue[],
  max: number,
): string | undefined => {
  if (v[key] === undefined) return undefined;
  if (typeof v[key] !== "string") {
    issues.push({ message: `${key} must be a string`, path: [key] });
    return undefined;
  }
  return v[key].slice(0, max);
};

const optBool = (
  v: Record<string, unknown>,
  key: string,
  issues: Issue[],
): boolean | undefined => {
  if (v[key] === undefined) return undefined;
  if (typeof v[key] !== "boolean") {
    issues.push({ message: `${key} must be a boolean`, path: [key] });
    return undefined;
  }
  return v[key];
};

const installInput = objectSchema<PwaInstallRequest>((v, issues) => ({
  name: str(v, "name", issues, 120),
  startUrl: str(v, "startUrl", issues, 8192),
  scope: optStr(v, "scope", issues, 8192),
  display: optStr(v, "display", issues, 32) as PwaInstallRequest["display"],
  themeColor: optStr(v, "themeColor", issues, 64),
  backgroundColor: optStr(v, "backgroundColor", issues, 64),
  iconDataUrl: optStr(v, "iconDataUrl", issues, 700_000),
  manifestUrl: optStr(v, "manifestUrl", issues, 8192),
  profile: optStr(v, "profile", issues, 64),
  createOsShortcut: optBool(v, "createOsShortcut", issues),
  openAfterInstall: optBool(v, "openAfterInstall", issues),
}));

function requireService(): PwaService {
  const svc = globalPwa[SERVICE_KEY];
  if (!svc) throw new Error("pwa service is not ready");
  return svc;
}

export default defineDesktopExtension({
  name: "pwa",
  setup: (host) => {
    const svc = new PwaService({
      appSupportDir: host.appSupportDir,
      emit: (apps) => host.emit("changed", { apps }),
    });
    globalPwa[SERVICE_KEY] = svc;
  },
  methods: {
    list: {
      input: emptyInput,
      handler: (): Promise<InstalledPwa[]> => requireService().list(),
    },
    get: {
      input: idInput,
      handler: (args: unknown): Promise<InstalledPwa | null> =>
        requireService().get((args as { id: string }).id),
    },
    install: {
      input: installInput,
      handler: (args: unknown): Promise<InstalledPwa> =>
        requireService().install(args as PwaInstallRequest),
    },
    uninstall: {
      input: idInput,
      handler: (args: unknown): Promise<boolean> =>
        requireService().uninstall((args as { id: string }).id),
    },
    launch: {
      input: idInput,
      handler: (args: unknown): Promise<boolean> =>
        requireService().launch((args as { id: string }).id),
    },
    revealAppsFolder: {
      input: emptyInput,
      handler: (): Promise<void> => revealPwaAppsFolder(),
    },
  },
});
