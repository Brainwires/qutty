// Clickable links, the desktop side: a desktop extension (`links`) beside `pty`, `ssh`, `hub`,
// `sandbox`, `voice` and `ollama`. The page finds link candidates in terminal output
// (lib/links.ts, lib/terminal-links.ts); this checks which paths exist and opens things:
//
// - `resolve`: which candidate paths exist (against the tile's directory and `$HOME`), and
//   whether each is a file or a folder. The page asks on hover and caches the answer briefly.
// - `open`: a URL in the default browser, a file in its default app, a path revealed in Finder
//   (Linux: the file manager). A file the OS would run instead of display (a script, an app, an
//   executable) is revealed instead of opened.
// - `editors` / `edit`: which of the editor presets are installed, and running the configured
//   editor command template on a file at a line.
// - `safariVersion`: the installed Safari's version, for a macOS web tile's user agent
//   (desktop/web-ua.ts, lib/web/user-agent.ts).
// - Help → "Qutty on GitHub" (the native menus, lib/workspace/menus.ts): the project's page in the
//   default browser, with or without a window open.
//
// Why not Denext's `shell` capability (`openExternal` / `openPath` / `reveal`, Denext 4.13.1): it
// confines `openPath` and `reveal` to the app's own data, cache and documents folders (or a path
// the user picked in a dialog this session), so it cannot open `~/Source/x/src/a.ts`, and turning
// it on bakes `--allow-run` of `open` and `osascript` into the app, which otherwise has no `run`
// permission at all. So, like desktop/ollama.ts, every command runs in a hidden PTY
// (`PtyRunner`), always as an argv (no shell): `/usr/bin/open` (macOS), `xdg-open` / `dbus-send`
// (Linux), or the editor's own program.
//
// On Windows nothing runs for open and reveal: a URL or a file goes to `ShellExecuteW`, a reveal
// to `explorer /select,` (desktop/os/win32.ts), and the editor runs as a plain process
// (desktop/run-command.ts). Paths follow Windows' rules there (lib/links.ts `resolvePath`).

import {
  defineDesktopExtension,
  type DesktopConfirmOptions,
} from "denext/desktop";
// The app's version (Denext's app version is deno.json's), for Help → About Qutty.
import denoJson from "../deno.json" with { type: "json" };
import {
  emptyInput,
  objectSchema,
  optInt,
  optStr,
  str,
  strList,
} from "./schema.ts";
import { ITEM, REPO_URL } from "../lib/workspace/menus.ts";
import { type CommandRunner, helperRunner } from "./ollama.ts";
import { findProgram } from "./run-command.ts";
import { revealInExplorer, shellOpen } from "./os/win32.ts";
import { showNativeEmojiPicker } from "./os/emoji-picker.ts";
import { type HostOs, hostOs } from "./os/env.ts";
import { isAbsolutePath } from "../lib/os-path.ts";
import {
  EDITOR_PRESETS,
  editorArgv,
  isOpenableUrl,
  type LinkEditRequest,
  type LinkOpenRequest,
  type LinkTarget,
  MAX_EDITOR_COMMAND,
  resolvePath,
} from "../lib/links.ts";
import { homeDir } from "./os/env.ts";
import { fileUrlToLocalPath } from "./open-file.ts";
import { safariVersion } from "./web-ua.ts";
import { FileAssociationsService } from "./file-associations.ts";
import {
  type FileAssociationGroupId,
  type FileAssociationsStatus,
  isFileAssociationGroupId,
  type SetFileAssociationsResult,
} from "../lib/file-associations.ts";

/** How many paths one `resolve` call may ask about (one terminal line's worth, generously). */
const MAX_RESOLVE = 64;
const MAX_PATH = 4096;
const RUN_TIMEOUT_MS = 15_000;
const QUICKLOOK_TIMEOUT_MS = 300_000;

/**
 * File extensions a default-app open would run (or install) rather than show: programs, scripts,
 * launchers and installers. Such a file is revealed instead. Best effort, like Denext's own
 * `openPath` denylist; an executable bit counts as well.
 */
// deno-fmt-ignore
const RUNS_ON_OPEN = new Set([
  "app", "command", "tool", "terminal", "scpt", "scptd", "applescript", "workflow", "action",
  "pkg", "mpkg", "dmg", "fileloc", "webloc", "inetloc", "prefpane", "saver", "kext", "osax",
  "desktop", "sh", "bash", "zsh", "csh", "ksh", "fish", "run", "appimage", "bin", "jar", "py",
  "pyw", "pyc", "pl", "rb", "php", "deb", "rpm", "flatpakref", "snap", "exe", "bat", "cmd",
  "com", "msi", "ps1", "vbs", "lnk",
  // Windows: what its shell runs, installs or mounts on open (Windows Script Host, mshta, the
  // screensaver and Control Panel hosts, regedit, ClickOnce, App Installer, disk images, …).
  "js", "jse", "vbe", "wsf", "wsh", "hta", "scr", "pif", "cpl", "msc", "reg", "url",
  "appref-ms", "application", "msix", "msixbundle", "appx", "appxbundle", "appinstaller",
  "msp", "mst", "chm", "iso", "img", "vhd", "vhdx", "settingcontent-ms", "psm1", "psd1", "inf",
  "gadget", "library-ms", "search-ms", "diagcab", "xbap",
]);

/** Whether a default-app open of `path` (a file with `mode`) would run it. */
export function runsOnOpen(path: string, mode: number | null): boolean {
  if (mode !== null && (mode & 0o111) !== 0) return true;
  // Windows drops trailing dots and spaces from a name (`evil.exe.` opens `evil.exe`), and an
  // NTFS stream (`a.txt:x.exe`) is not the name's extension: both are judged by what is left.
  const name = path.slice(
    Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1,
  ).toLowerCase().replace(/:.*$/, "").replace(/[. ]+$/, "");
  const dot = name.lastIndexOf(".");
  return dot > 0 && RUNS_ON_OPEN.has(name.slice(dot + 1));
}

type Os = HostOs;

/** Windows' shell calls (desktop/os/win32.ts), injectable for tests. */
export interface WindowsShell {
  open(target: string): void;
  reveal(path: string): void;
}

const WIN_SHELL: WindowsShell = {
  open: (target) => shellOpen(target),
  reveal: (path) => revealInExplorer(path),
};

/** What a path is, or `null` when it does not exist (`Deno.stat`, injectable for tests). */
type StatFn = (
  path: string,
) => Promise<
  { isFile: boolean; isDirectory: boolean; mode: number | null } | null
>;

async function realStat(path: string) {
  try {
    const s = await Deno.stat(path);
    return { isFile: s.isFile, isDirectory: s.isDirectory, mode: s.mode };
  } catch {
    return null;
  }
}

type RealPathFn = (path: string) => Promise<string | null>;

async function defaultRealPath(path: string): Promise<string | null> {
  try {
    return await Deno.realPath(path);
  } catch {
    return null;
  }
}

/**
 * The argv that opens a URL or a path, or reveals a path, on macOS or Linux. Pure; the path is one
 * argument. (Windows runs nothing: {@linkcode WindowsShell}.)
 */
export function openCommand(
  os: "darwin" | "linux",
  action: "url" | "open" | "reveal" | "quicklook",
  target: string,
): string[] {
  if (os === "darwin") {
    if (action === "quicklook") return ["/usr/bin/qlmanage", "-p", target];
    return action === "reveal"
      ? ["/usr/bin/open", "-R", target]
      : ["/usr/bin/open", target];
  }
  if (action === "quicklook") return ["xdg-open", target];
  if (action !== "reveal") return ["xdg-open", target];
  return [
    "dbus-send",
    "--session",
    "--dest=org.freedesktop.FileManager1",
    "--type=method_call",
    "/org/freedesktop/FileManager1",
    "org.freedesktop.FileManager1.ShowItems",
    // dbus-send splits `array:string:` values on commas.
    `array:string:file://${encodeURI(target).replace(/,/g, "%2C")}`,
    "string:",
  ];
}

/** The links service (exported for tests, which fake the runner, `stat` and the program lookup). */
export class LinkService {
  #runner: CommandRunner;
  #stat: StatFn;
  #realPath: RealPathFn;
  #find: (name: string) => Promise<string | undefined>;
  #os: Os;
  #home: string | undefined;
  #shell: WindowsShell;

  constructor(opts: {
    runner: CommandRunner;
    stat?: StatFn;
    realPath?: RealPathFn;
    find?: (name: string) => Promise<string | undefined>;
    os?: Os;
    home?: string;
    /** Windows: the shell calls (default: desktop/os/win32.ts). */
    shell?: WindowsShell;
  }) {
    this.#runner = opts.runner;
    this.#stat = opts.stat ?? realStat;
    this.#realPath = opts.realPath ?? defaultRealPath;
    this.#find = opts.find ?? ((name) => findProgram(name));
    this.#os = opts.os ?? hostOs;
    this.#home = opts.home ?? homeDir();
    this.#shell = opts.shell ?? WIN_SHELL;
  }

  /** A path resolved by this OS's rules (lib/links.ts `resolvePath`). */
  #resolvePath(path: string, cwd: string | undefined): string | undefined {
    return resolvePath(
      path,
      cwd,
      this.#home,
      this.#os === "windows" ? "windows" : "posix",
    );
  }

  /** Each path resolved against `cwd` and the home folder, if it exists. */
  async resolve(
    cwd: string | undefined,
    paths: string[],
  ): Promise<(LinkTarget | null)[]> {
    return await Promise.all(paths.map(async (p) => {
      const path = this.#resolvePath(p, cwd);
      if (!path) return null;
      const s = await this.#stat(path);
      if (!s || (!s.isFile && !s.isDirectory)) return null;
      return { path, kind: s.isDirectory ? "dir" : "file" } as LinkTarget;
    }));
  }

  /** Open a URL, open a file (a folder or a runnable file is revealed), or reveal a path. */
  async open(req: LinkOpenRequest): Promise<void> {
    if (req.kind === "url") {
      if (!isOpenableUrl(req.url)) throw new Error("not a URL Qutty opens");
      const parsed = new URL(req.url);
      // Never pass raw `file://` URLs directly to the OS opener (which would bypass `runsOnOpen()`
      // and allow remote SMB/UNC hostnames): decode strictly local `file://` URLs and route them
      // through the `kind: "open"` handler so symlink + executable guards apply.
      if (parsed.protocol === "file:") {
        const localPath = fileUrlToLocalPath(req.url, this.#os);
        if (!localPath) throw new Error("not a URL Qutty opens");
        return await this.open({ kind: "open", path: localPath });
      }
      if (
        parsed.protocol !== "http:" &&
        parsed.protocol !== "https:" &&
        parsed.protocol !== "mailto:"
      ) {
        throw new Error("not a URL Qutty opens");
      }
      // The normalized href: what was checked is what is opened.
      const href = parsed.href;
      if (this.#os === "windows") return this.#shell.open(href);
      return await this.#run(openCommand(this.#os, "url", href));
    }
    const path = this.#resolvePath(req.path, undefined);
    if (!path || !isAbsolutePath(req.path)) {
      throw new Error("the path must be absolute");
    }
    if (/^\\\\/.test(path)) {
      throw new Error("refusing to open remote UNC path");
    }
    const s = await this.#stat(path);
    if (!s) throw new Error(`${path} does not exist`);
    if (req.kind === "quicklook") {
      if (this.#os !== "darwin") {
        throw new Error("Quick Look is only available on macOS");
      }
      return await this.#run(
        openCommand("darwin", "quicklook", path),
        QUICKLOOK_TIMEOUT_MS,
      );
    }
    const real = req.kind === "open" ? await this.#realPath(path) : null;
    const reveal = req.kind === "reveal" || s.isDirectory ||
      runsOnOpen(path, s.mode) ||
      (real !== null && runsOnOpen(real, s.mode));
    if (this.#os === "windows") {
      return reveal ? this.#shell.reveal(path) : this.#shell.open(path);
    }
    if (!reveal) return await this.#run(openCommand(this.#os, "open", path));
    try {
      await this.#run(openCommand(this.#os, "reveal", path));
    } catch (err) {
      // Linux without a FileManager1 service (no file manager running): open the folder instead.
      if (this.#os === "darwin") throw err;
      const dir = s.isDirectory
        ? path
        : path.slice(0, path.lastIndexOf("/")) || "/";
      await this.#run(openCommand(this.#os, "open", dir));
    }
  }

  /** The ids of the editor presets whose program is installed. */
  async editors(): Promise<string[]> {
    const found = await Promise.all(
      EDITOR_PRESETS.map(async (p) =>
        (await this.#find(p.program)) ? p.id : null
      ),
    );
    return found.filter((id): id is string => id !== null);
  }

  /** The argv `edit` would run (its program looked up), or why not. Exported for the real check. */
  async editArgv(req: LinkEditRequest): Promise<string[]> {
    const argv = editorArgv(req.command, req);
    if (!argv) throw new Error("the editor command is not usable");
    const s = await this.#stat(req.file);
    if (!s?.isFile) throw new Error(`${req.file} is not a file`);
    const program = await this.#find(argv[0]);
    if (!program) throw new Error(`${argv[0]} is not installed`);
    return [program, ...argv.slice(1)];
  }

  /** Run the editor command on a file. */
  async edit(req: LinkEditRequest): Promise<void> {
    await this.#run(await this.editArgv(req));
  }

  async #run(argv: string[], timeoutMs = RUN_TIMEOUT_MS): Promise<void> {
    const [program, ...args] = argv;
    const path = isAbsolutePath(program) ? program : await this.#find(program);
    if (!path) throw new Error(`${program} is not installed`);
    const r = await this.#runner.run(path, args, { timeoutMs });
    if (r.code !== 0) {
      const why = r.out.trim().split("\n").at(-1) ?? "";
      throw new Error(
        `${program} exited with ${r.code}${why ? `: ${why}` : ""}`,
      );
    }
  }
}

let service: LinkService | undefined;
let assocService: FileAssociationsService | undefined;

function requireService(): LinkService {
  if (!service) throw new Error("links are not available");
  return service;
}

function requireAssocService(): FileAssociationsService {
  if (!assocService) throw new Error("file associations are not available");
  return assocService;
}

const resolveInput = objectSchema<{ cwd?: string; paths: string[] }>(
  (v, issues) => {
    const cwd = optStr(v, "cwd", issues, MAX_PATH);
    return {
      ...(cwd === undefined ? {} : { cwd }),
      paths: strList(v, "paths", issues, MAX_RESOLVE, MAX_PATH),
    };
  },
);

const openInput = objectSchema<LinkOpenRequest>((v, issues) => {
  if (v.kind === "url") {
    return { kind: "url", url: str(v, "url", issues, 8192) };
  }
  if (v.kind !== "open" && v.kind !== "reveal" && v.kind !== "quicklook") {
    issues.push({
      message: "kind must be url, open, reveal or quicklook",
      path: ["kind"],
    });
  }
  return {
    kind: v.kind === "reveal"
      ? "reveal"
      : v.kind === "quicklook"
      ? "quicklook"
      : "open",
    path: str(v, "path", issues, MAX_PATH),
  };
});

const editInput = objectSchema<LinkEditRequest>((v, issues) => {
  const line = optInt(v, "line", issues, 1, 1e8);
  const col = optInt(v, "col", issues, 1, 1e8);
  return {
    command: str(v, "command", issues, MAX_EDITOR_COMMAND),
    file: str(v, "file", issues, MAX_PATH),
    ...(line === undefined ? {} : { line }),
    ...(col === undefined ? {} : { col }),
  };
});

/** Help → About Qutty (Windows): the OS's message box. OK (0) or Qutty on GitHub (1). */
export function aboutQuestion(version: string): DesktopConfirmOptions {
  return {
    title: "About Qutty",
    message: `Qutty ${version}`,
    detail:
      "A tiling terminal: the terminal you are using gets the most space.\n" +
      "MIT License. " + REPO_URL,
    buttons: ["OK", "Qutty on GitHub"],
    defaultId: 0,
    cancelId: 0,
    kind: "info",
  };
}

const setFileAssociationsInput = objectSchema<{
  groups?: FileAssociationGroupId[];
}>((v, issues) => {
  if (v.groups === undefined) return {};
  const raw = strList(v, "groups", issues, 16, 32);
  const groups: FileAssociationGroupId[] = [];
  for (const id of raw) {
    if (!isFileAssociationGroupId(id)) {
      issues.push({
        message: `unknown file association group: ${id}`,
        path: ["groups"],
      });
    } else {
      groups.push(id);
    }
  }
  return { groups };
});

export default defineDesktopExtension({
  name: "links",
  setup: (host) => {
    const runner = helperRunner();
    service = new LinkService({ runner });
    assocService = new FileAssociationsService({ runner });
    const openRepo = () =>
      service?.open({ kind: "url", url: REPO_URL }).catch((err) =>
        console.error("links: could not open the project page", err)
      );
    host.onAppMenuItem((id) => {
      if (id === ITEM.repo) {
        void openRepo();
        return;
      }
      if (id !== ITEM.about) return;
      host.confirm(aboutQuestion(denoJson.version)).then(
        (choice) => choice === 1 ? openRepo() : undefined,
        (err) => console.warn("links: could not show About Qutty", err),
      );
    });
  },
  methods: {
    /** Which candidate paths exist (resolved against `cwd` and `$HOME`), file or folder. */
    resolve: {
      input: resolveInput,
      handler: (args: unknown): Promise<(LinkTarget | null)[]> => {
        const a = args as { cwd?: string; paths: string[] };
        return requireService().resolve(a.cwd, a.paths);
      },
    },
    /** Open a URL or a file, or reveal a path. */
    open: {
      input: openInput,
      handler: (args: unknown): Promise<void> =>
        requireService().open(args as LinkOpenRequest),
    },
    /**
     * The installed Safari's `<major>.<minor>` for a macOS web tile's user agent
     * (desktop/web-ua.ts, lib/web/user-agent.ts); `null` off macOS.
     */
    safariVersion: {
      input: emptyInput,
      handler: (): Promise<string | null> =>
        Promise.resolve(safariVersion() ?? null),
    },
    /** The installed editor presets (lib/links.ts EDITOR_PRESETS ids). */
    editors: {
      input: emptyInput,
      handler: (): Promise<string[]> => requireService().editors(),
    },
    /** Run the editor command template on a file at a line. */
    edit: {
      input: editInput,
      handler: (args: unknown): Promise<void> =>
        requireService().edit(args as LinkEditRequest),
    },
    /** Query OS default document opener status for Qutty's supported file format groups. */
    fileAssociationsStatus: {
      input: emptyInput,
      handler: (): Promise<FileAssociationsStatus> =>
        requireAssocService().status(),
    },
    /** Register Qutty as the OS default document opener for one or more format groups. */
    setFileAssociations: {
      input: setFileAssociationsInput,
      handler: (args: unknown): Promise<SetFileAssociationsResult> => {
        const a = args as { groups?: FileAssociationGroupId[] };
        return requireAssocService().set(a.groups);
      },
    },
    /** Open the OS's native Emoji & Symbols character palette for the active text input. */
    showEmojiPicker: {
      input: emptyInput,
      handler: (): Promise<boolean> => Promise.resolve(showNativeEmojiPicker()),
    },
  },
});
