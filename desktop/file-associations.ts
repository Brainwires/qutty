/**
 * Desktop backend for OS default document opener & file associations.
 *
 * - **macOS (`darwin`)**: queries and sets default UTI handlers via Apple CoreFoundation +
 *   CoreServices FFI (`LSCopyDefaultRoleHandlerForContentType` /
 *   `LSSetDefaultRoleHandlerForContentType`), with `lsregister -f` when registering a packaged
 *   `Qutty.app`. Zero external CLI dependencies.
 * - **Linux (`linux`)**: queries and registers MIME types via `xdg-mime query default` /
 *   `xdg-mime default org.qutty.Qutty.desktop <mimes...>` through `helperRunner()`.
 * - **Windows (`windows`)**: queries `HKCU\...\FileExts\.ext\UserChoice` via `reg.exe`, registers
 *   per-user `Qutty.Document` ProgID + `OpenWithProgids` + `RegisteredApplications` (no admin
 *   rights needed), and opens `ms-settings:defaultapps` so the user can confirm in Windows Settings.
 *
 * Exposed through the `links` desktop extension (`desktop/links.ts`). Pure over injectable OS
 * hooks for deterministic cross-platform unit tests (`tests/file_associations_test.ts`).
 *
 * @module
 */

import {
  ALL_FILE_ASSOCIATION_GROUP_IDS,
  FILE_ASSOCIATION_GROUPS,
  type FileAssociationGroupDef,
  type FileAssociationGroupId,
  type FileAssociationGroupStatus,
  type FileAssociationsStatus,
  formatHandlerName,
  isFileAssociationGroupId,
  isQuttyHandlerId,
  parseRegQueryValue,
  parseXdgMimeDefault,
  QUTTY_APP_ID,
  QUTTY_LINUX_DESKTOP,
  QUTTY_WINDOWS_PROGID,
  type SetFileAssociationsResult,
} from "../lib/file-associations.ts";
import { type CommandRunner, helperRunner } from "./ollama.ts";
import { type HostOs, hostOs } from "./os/env.ts";
import { shellOpen } from "./os/win32.ts";
import { findProgram } from "./run-command.ts";

const RUN_TIMEOUT_MS = 15_000;
const kCFStringEncodingUTF8 = 0x08000100;
// kLSRolesEditor (0x04) | kLSRolesViewer (0x02)
const kLSRolesViewerAndEditor = 0x00000006;
const kLSRolesAll = 0xffffffff;

const LSREGISTER_PATH =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

/** macOS LaunchServices UTI bridge (injectable for tests). */
export interface MacosUtiBridge {
  getDefaultHandler(uti: string): string | null;
  setDefaultHandler(uti: string, bundleId: string): number;
  /** Path to Qutty.app if running from (or installed as) a packaged bundle, else null. */
  appBundlePath(): Promise<string | null>;
  registerBundle(appPath: string): Promise<void>;
}

interface CoreServicesLibs {
  cf: Deno.DynamicLibrary<{
    CFStringCreateWithCString: {
      parameters: ["pointer", "buffer", "u32"];
      result: "pointer";
    };
    CFStringGetCString: {
      parameters: ["pointer", "buffer", "isize", "u32"];
      result: "bool";
    };
    CFRelease: { parameters: ["pointer"]; result: "void" };
  }>;
  cs: Deno.DynamicLibrary<{
    LSCopyDefaultRoleHandlerForContentType: {
      parameters: ["pointer", "u32"];
      result: "pointer";
    };
    LSSetDefaultRoleHandlerForContentType: {
      parameters: ["pointer", "u32", "pointer"];
      result: "i32";
    };
  }>;
}

let cachedLibs: CoreServicesLibs | null | undefined;
const enc = new TextEncoder();
const dec = new TextDecoder();

function loadCoreServices(): CoreServicesLibs | null {
  if (cachedLibs !== undefined) return cachedLibs;
  if (Deno.build.os !== "darwin") {
    cachedLibs = null;
    return null;
  }
  try {
    const cf = Deno.dlopen(
      "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation",
      {
        CFStringCreateWithCString: {
          parameters: ["pointer", "buffer", "u32"],
          result: "pointer",
        },
        CFStringGetCString: {
          parameters: ["pointer", "buffer", "isize", "u32"],
          result: "bool",
        },
        CFRelease: { parameters: ["pointer"], result: "void" },
      },
    );
    const cs = Deno.dlopen(
      "/System/Library/Frameworks/CoreServices.framework/CoreServices",
      {
        LSCopyDefaultRoleHandlerForContentType: {
          parameters: ["pointer", "u32"],
          result: "pointer",
        },
        LSSetDefaultRoleHandlerForContentType: {
          parameters: ["pointer", "u32", "pointer"],
          result: "i32",
        },
      },
    );
    cachedLibs = { cf, cs };
    return cachedLibs;
  } catch {
    cachedLibs = null;
    return null;
  }
}

function makeCfString(
  libs: CoreServicesLibs,
  value: string,
): Deno.PointerValue {
  const bytes = enc.encode(`${value}\0`);
  return libs.cf.symbols.CFStringCreateWithCString(
    null,
    bytes,
    kCFStringEncodingUTF8,
  );
}

/** Detect `*.app` path from `execPath` or standard macOS Applications folders. */
export async function findMacosQuttyApp(
  execPath: string = Deno.execPath(),
  home: string | undefined = Deno.env.get("HOME"),
  exists: (p: string) => Promise<boolean> = (p) =>
    Deno.stat(p).then((s) => s.isDirectory, () => false),
): Promise<string | null> {
  const marker = ".app/Contents/";
  const idx = execPath.indexOf(marker);
  if (idx > 0) return execPath.slice(0, idx + 4);
  const candidates = [
    "/Applications/Qutty.app",
    ...(home ? [`${home}/Applications/Qutty.app`] : []),
  ];
  for (const c of candidates) {
    if (await exists(c)) return c;
  }
  return null;
}

function createRealMacosUtiBridge(runner: CommandRunner): MacosUtiBridge {
  return {
    getDefaultHandler(uti: string): string | null {
      const libs = loadCoreServices();
      if (!libs) return null;
      const cfUti = makeCfString(libs, uti);
      if (!cfUti) return null;
      try {
        // Query Viewer|Editor first (the exact role mask written by `setDefaultHandler` and
        // honored by Finder / NSWorkspace), falling back to `kLSRolesAll` if unset.
        const res = libs.cs.symbols.LSCopyDefaultRoleHandlerForContentType(
          cfUti,
          kLSRolesViewerAndEditor,
        ) || libs.cs.symbols.LSCopyDefaultRoleHandlerForContentType(
          cfUti,
          kLSRolesAll,
        );
        if (!res) return null;
        try {
          const buf = new Uint8Array(512);
          const ok = libs.cf.symbols.CFStringGetCString(
            res,
            buf,
            BigInt(buf.length),
            kCFStringEncodingUTF8,
          );
          if (!ok) return null;
          const nul = buf.indexOf(0);
          return dec.decode(buf.subarray(0, nul >= 0 ? nul : buf.length));
        } finally {
          libs.cf.symbols.CFRelease(res);
        }
      } finally {
        libs.cf.symbols.CFRelease(cfUti);
      }
    },
    setDefaultHandler(uti: string, bundleId: string): number {
      const libs = loadCoreServices();
      if (!libs) return -1;
      const cfUti = makeCfString(libs, uti);
      const cfBundle = makeCfString(libs, bundleId);
      if (!cfUti || !cfBundle) {
        if (cfUti) libs.cf.symbols.CFRelease(cfUti);
        if (cfBundle) libs.cf.symbols.CFRelease(cfBundle);
        return -1;
      }
      try {
        // Set for both Viewer and Editor roles so Finder Open and Edit both launch Qutty.
        return libs.cs.symbols.LSSetDefaultRoleHandlerForContentType(
          cfUti,
          kLSRolesViewerAndEditor,
          cfBundle,
        );
      } finally {
        libs.cf.symbols.CFRelease(cfUti);
        libs.cf.symbols.CFRelease(cfBundle);
      }
    },
    appBundlePath: () => findMacosQuttyApp(),
    registerBundle: async (appPath: string) => {
      await runner.run(LSREGISTER_PATH, ["-f", appPath], {
        timeoutMs: RUN_TIMEOUT_MS,
      }).catch(() => {});
    },
  };
}

/** Injectable dependencies for {@linkcode FileAssociationsService}. */
export interface FileAssociationsServiceOptions {
  os?: HostOs;
  runner?: CommandRunner;
  find?: (name: string) => Promise<string | undefined>;
  macos?: MacosUtiBridge;
  execPath?: string;
  openWindowsSettings?: () => void;
}

/** Cross-platform OS document-association service. */
export class FileAssociationsService {
  #os: HostOs;
  #runner: CommandRunner;
  #find: (name: string) => Promise<string | undefined>;
  #macos: MacosUtiBridge;
  #execPath: string;
  #openWinSettings: () => void;

  constructor(opts: FileAssociationsServiceOptions = {}) {
    this.#os = opts.os ?? hostOs;
    this.#runner = opts.runner ?? helperRunner();
    this.#find = opts.find ?? ((name) => findProgram(name));
    this.#macos = opts.macos ?? createRealMacosUtiBridge(this.#runner);
    this.#execPath = opts.execPath ?? Deno.execPath();
    this.#openWinSettings = opts.openWindowsSettings ??
      (() => shellOpen("ms-settings:defaultapps"));
  }

  /** Query the current OS default handler for every supported document group. */
  async status(): Promise<FileAssociationsStatus> {
    if (this.#os === "darwin") return await this.#macosStatus();
    if (this.#os === "linux") return await this.#linuxStatus();
    return await this.#windowsStatus();
  }

  /** Associate Qutty as the default document opener for the requested groups (default: all). */
  async set(
    requested?: readonly FileAssociationGroupId[],
  ): Promise<SetFileAssociationsResult> {
    const ids = requested && requested.length > 0
      ? requested.filter(isFileAssociationGroupId)
      : [...ALL_FILE_ASSOCIATION_GROUP_IDS];
    const groups = FILE_ASSOCIATION_GROUPS.filter((g) => ids.includes(g.id));
    if (groups.length === 0) {
      return {
        result: "failed",
        status: await this.status(),
        message: "No supported document format groups were selected.",
      };
    }
    if (this.#os === "darwin") return await this.#setMacos(groups);
    if (this.#os === "linux") return await this.#setLinux(groups);
    return await this.#setWindows(groups);
  }

  // --- macOS ---------------------------------------------------------------------------------

  async #macosStatus(): Promise<FileAssociationsStatus> {
    const bundle = await this.#macos.appBundlePath();
    const groups: FileAssociationGroupStatus[] = FILE_ASSOCIATION_GROUPS.map(
      (g) => {
        const probeUtis = g.utis.slice(0, 3);
        const handlers = probeUtis.map((u) => this.#macos.getDefaultHandler(u));
        // Ignore unregistered alias UTIs (e.g. `public.markdown` on macOS where only
        // `net.daringfireball.markdown` is registered) when determining group default state.
        const resolved = handlers.filter((h): h is string => h !== null);
        const quttyCount = resolved.filter((h) => isQuttyHandlerId(h)).length;
        const primary = resolved[0] ?? null;
        const isDefault = resolved.length > 0 && quttyCount === resolved.length;
        const partial = !isDefault && quttyCount > 0;
        return {
          id: g.id,
          label: g.label,
          summary: g.summary,
          extensions: g.extensions,
          isDefault,
          partial,
          currentHandler: isDefault ? "Qutty" : formatHandlerName(primary),
          currentHandlerId: isDefault ? QUTTY_APP_ID : primary,
        };
      },
    );
    return {
      platform: "darwin",
      canSet: bundle !== null,
      ...(bundle === null
        ? {
          reason:
            "Install the packaged Qutty.app to register as the default document opener.",
        }
        : {}),
      allDefault: groups.every((g) => g.isDefault),
      groups,
    };
  }

  async #setMacos(
    groups: readonly FileAssociationGroupDef[],
  ): Promise<SetFileAssociationsResult> {
    const bundle = await this.#macos.appBundlePath();
    if (!bundle) {
      return {
        result: "not-supported",
        status: await this.#macosStatus(),
      };
    }
    await this.#macos.registerBundle(bundle);
    let okCount = 0;
    let total = 0;
    for (const g of groups) {
      for (const uti of g.utis) {
        total++;
        const rc = this.#macos.setDefaultHandler(uti, QUTTY_APP_ID);
        if (rc === 0) okCount++;
      }
    }
    const status = await this.#macosStatus();
    if (okCount === 0) {
      return {
        result: "failed",
        status,
        message:
          "macOS LaunchServices declined the registration. Re-install the latest Qutty.app bundle and try again.",
      };
    }
    const requestedIds = new Set(groups.map((g) => g.id));
    const allRequestedDefault = status.groups
      .filter((g) => requestedIds.has(g.id))
      .every((g) => g.isDefault);
    return {
      result: okCount === total || allRequestedDefault ? "ok" : "partial",
      status,
    };
  }

  // --- Linux ---------------------------------------------------------------------------------

  async #linuxStatus(): Promise<FileAssociationsStatus> {
    const xdgMime = await this.#find("xdg-mime");
    const groups: FileAssociationGroupStatus[] = [];
    for (const g of FILE_ASSOCIATION_GROUPS) {
      let primary: string | null = null;
      let quttyCount = 0;
      const probeMimes = g.mimeTypes.slice(0, 2);
      if (xdgMime) {
        for (const mime of probeMimes) {
          const r = await this.#runner.run(
            xdgMime,
            ["query", "default", mime],
            {
              timeoutMs: RUN_TIMEOUT_MS,
            },
          ).catch(() => ({ code: 1, out: "" }));
          const handler = r.code === 0 ? parseXdgMimeDefault(r.out) : null;
          if (primary === null && handler) primary = handler;
          if (isQuttyHandlerId(handler)) quttyCount++;
        }
      }
      const isDefault = probeMimes.length > 0 &&
        quttyCount === probeMimes.length;
      const partial = !isDefault && quttyCount > 0;
      groups.push({
        id: g.id,
        label: g.label,
        summary: g.summary,
        extensions: g.extensions,
        isDefault,
        partial,
        currentHandler: isDefault ? "Qutty" : formatHandlerName(primary),
        currentHandlerId: isDefault ? QUTTY_LINUX_DESKTOP : primary,
      });
    }
    return {
      platform: "linux",
      canSet: xdgMime !== undefined,
      ...(xdgMime === undefined
        ? { reason: "Install xdg-utils (`xdg-mime`) to manage default apps." }
        : {}),
      allDefault: groups.every((g) => g.isDefault),
      groups,
    };
  }

  async #setLinux(
    groups: readonly FileAssociationGroupDef[],
  ): Promise<SetFileAssociationsResult> {
    const xdgMime = await this.#find("xdg-mime");
    if (!xdgMime) {
      return {
        result: "not-supported",
        status: await this.#linuxStatus(),
      };
    }
    const mimes = [...new Set(groups.flatMap((g) => g.mimeTypes))];
    const r = await this.#runner.run(
      xdgMime,
      ["default", QUTTY_LINUX_DESKTOP, ...mimes],
      { timeoutMs: RUN_TIMEOUT_MS },
    );
    const status = await this.#linuxStatus();
    if (r.code !== 0) {
      return {
        result: "failed",
        status,
        message: `xdg-mime exited with ${r.code}.`,
      };
    }
    return { result: "ok", status };
  }

  // --- Windows -------------------------------------------------------------------------------

  async #queryWindowsExt(regExe: string, ext: string): Promise<string | null> {
    const ucKey =
      `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.${ext}\\UserChoice`;
    const r = await this.#runner.run(regExe, ["query", ucKey, "/v", "ProgId"], {
      timeoutMs: RUN_TIMEOUT_MS,
    }).catch(() => ({ code: 1, out: "" }));
    if (r.code === 0) {
      const progId = parseRegQueryValue(r.out, "ProgId");
      if (progId) return progId;
    }
    const cls = await this.#runner.run(
      regExe,
      ["query", `HKCU\\Software\\Classes\\.${ext}`, "/ve"],
      { timeoutMs: RUN_TIMEOUT_MS },
    ).catch(() => ({ code: 1, out: "" }));
    return cls.code === 0 ? parseRegQueryValue(cls.out, "(Default)") : null;
  }

  async #windowsStatus(): Promise<FileAssociationsStatus> {
    const regExe = (await this.#find("reg.exe")) ?? "reg.exe";
    const groups: FileAssociationGroupStatus[] = [];
    for (const g of FILE_ASSOCIATION_GROUPS) {
      const probeExts = g.extensions.slice(0, 2);
      let primary: string | null = null;
      let quttyCount = 0;
      for (const ext of probeExts) {
        const progId = await this.#queryWindowsExt(regExe, ext);
        if (primary === null && progId) primary = progId;
        if (isQuttyHandlerId(progId)) quttyCount++;
      }
      const isDefault = probeExts.length > 0 && quttyCount === probeExts.length;
      const partial = !isDefault && quttyCount > 0;
      groups.push({
        id: g.id,
        label: g.label,
        summary: g.summary,
        extensions: g.extensions,
        isDefault,
        partial,
        currentHandler: isDefault ? "Qutty" : formatHandlerName(primary),
        currentHandlerId: isDefault ? QUTTY_WINDOWS_PROGID : primary,
      });
    }
    return {
      platform: "windows",
      canSet: true,
      allDefault: groups.every((g) => g.isDefault),
      groups,
    };
  }

  async #setWindows(
    groups: readonly FileAssociationGroupDef[],
  ): Promise<SetFileAssociationsResult> {
    const regExe = (await this.#find("reg.exe")) ?? "reg.exe";
    const exe = this.#execPath;
    const regAdd = (args: string[]) =>
      this.#runner.run(regExe, ["add", ...args, "/f"], {
        timeoutMs: RUN_TIMEOUT_MS,
      });

    // Register per-user ProgID `Qutty.Document` (requires no admin elevation).
    const baseKey = `HKCU\\Software\\Classes\\${QUTTY_WINDOWS_PROGID}`;
    const cmdRes = await regAdd([
      `${baseKey}\\shell\\open\\command`,
      "/ve",
      "/t",
      "REG_SZ",
      "/d",
      `"${exe}" "%1"`,
    ]);
    if (cmdRes.code !== 0) {
      return {
        result: "failed",
        status: await this.#windowsStatus(),
        message:
          `Could not register Qutty file handler (reg.exe exited with ${cmdRes.code}).`,
      };
    }
    await regAdd([baseKey, "/ve", "/t", "REG_SZ", "/d", "Qutty Document"]);
    await regAdd([
      `${baseKey}\\DefaultIcon`,
      "/ve",
      "/t",
      "REG_SZ",
      "/d",
      `"${exe}",0`,
    ]);

    // Register under HKCU\Software\Brainwires\Qutty\Capabilities\FileAssociations + RegisteredApplications.
    const capBase = "HKCU\\Software\\Brainwires\\Qutty\\Capabilities";
    await regAdd([
      capBase,
      "/v",
      "ApplicationName",
      "/t",
      "REG_SZ",
      "/d",
      "Qutty",
    ]);
    await regAdd([
      capBase,
      "/v",
      "ApplicationDescription",
      "/t",
      "REG_SZ",
      "/d",
      "Qutty tiling terminal, browser, and built-in document editor",
    ]);
    await regAdd([
      "HKCU\\Software\\RegisteredApplications",
      "/v",
      "Qutty",
      "/t",
      "REG_SZ",
      "/d",
      "Software\\Brainwires\\Qutty\\Capabilities",
    ]);

    for (const g of groups) {
      for (const ext of g.extensions) {
        await regAdd([
          `HKCU\\Software\\Classes\\.${ext}\\OpenWithProgids`,
          "/v",
          QUTTY_WINDOWS_PROGID,
          "/t",
          "REG_NONE",
        ]);
        await regAdd([
          `${capBase}\\FileAssociations`,
          "/v",
          `.${ext}`,
          "/t",
          "REG_SZ",
          "/d",
          QUTTY_WINDOWS_PROGID,
        ]);
      }
    }

    // Windows 10/11 protects UserChoice with a per-user hash; open Settings → Default apps
    // so the user can confirm Qutty for the registered formats.
    try {
      this.#openWinSettings();
    } catch { /* best effort */ }

    return {
      result: "settings-opened",
      status: await this.#windowsStatus(),
    };
  }
}
