// The OS accessibility settings, the desktop side: a desktop extension (`a11y`) beside `links`
// and the others. Its one method, `read`, answers the reading lib/workspace/os-a11y.ts describes
// ({ textScale, highContrast, reduceTransparency, reduceMotion }), from one backend per OS:
//
// - macOS: `defaults export com.apple.universalaccess -` (Accessibility → Display → Text size,
//   with Qutty's own per-app override, Increase contrast, Reduce transparency, Reduce motion).
// - Linux: GNOME's `gsettings` keys and KDE's kdeglobals `forceFontDPI`.
// - Windows: `reg query` of the HKCU values (no Windows build yet: written for the port).
//
// The page asks at load and again whenever its window gains focus (app/use-ui-scale.ts): the
// settings change in System Settings, which takes the focus, so no timer polls. Programs run in
// a hidden PTY (`PtyRunner`), as every program the app starts does (desktop/links.ts says why);
// on Windows, where that path is not built, through `Deno.Command`. Nothing is written.

import { defineDesktopExtension } from "denext/desktop";
import { emptyInput } from "./schema.ts";
import { type CommandRunner, PtyRunner } from "./ollama.ts";
import { QUTTY_APP_ID } from "./ipc.ts";
import {
  type OsA11y,
  parseLinuxA11y,
  parseMacUniversalAccess,
  parseWindowsA11y,
  UNKNOWN_A11Y,
} from "../lib/workspace/os-a11y.ts";

const RUN_TIMEOUT_MS = 5_000;
/** Reads closer together than this answer the last one (focus can bounce between windows). */
const FRESH_MS = 1_500;

/** One OS's way of reading its settings. */
export type A11yBackend = (runner: CommandRunner) => Promise<OsA11y>;

/** A program's output, or `undefined` when it failed or is missing. */
async function output(
  runner: CommandRunner,
  program: string,
  args: string[],
): Promise<string | undefined> {
  try {
    const r = await runner.run(program, args, { timeoutMs: RUN_TIMEOUT_MS });
    return r.code === 0 ? r.out : undefined;
  } catch {
    return undefined;
  }
}

/** macOS: the universal access domain, as an XML plist. */
export const macBackend: A11yBackend = async (runner) => {
  const xml = await output(runner, "/usr/bin/defaults", [
    "export",
    "com.apple.universalaccess",
    "-",
  ]);
  return xml === undefined
    ? { ...UNKNOWN_A11Y }
    : parseMacUniversalAccess(xml, QUTTY_APP_ID);
};

/** Where the Linux backend finds kdeglobals: `$XDG_CONFIG_HOME`, else `$HOME/.config`. */
export interface LinuxA11yDeps {
  readFile: (path: string) => string | undefined;
  home: string | undefined;
  configHome: string | undefined;
}

/** The process's own: its environment and the real file system. */
function linuxDeps(): LinuxA11yDeps {
  return {
    readFile: readText,
    home: Deno.env.get("HOME"),
    configHome: Deno.env.get("XDG_CONFIG_HOME"),
  };
}

/**
 * Linux: GNOME's gsettings (when there is a gsettings) and KDE's kdeglobals. The environment is
 * read only when no `deps` are given: an injected `home` / `configHome` (even `undefined`) is
 * used as is.
 */
export function linuxBackend(deps: LinuxA11yDeps = linuxDeps()): A11yBackend {
  const { readFile, home, configHome } = deps;
  return async (runner) => {
    const get = (schema: string, key: string) =>
      output(runner, "gsettings", ["get", schema, key]);
    const [textScalingFactor, highContrast, enableAnimations] = await Promise
      .all([
        get("org.gnome.desktop.interface", "text-scaling-factor"),
        get("org.gnome.desktop.a11y.interface", "high-contrast"),
        get("org.gnome.desktop.interface", "enable-animations"),
      ]);
    const config = configHome || (home ? `${home}/.config` : undefined);
    const kdeglobals = config ? readFile(`${config}/kdeglobals`) : undefined;
    return parseLinuxA11y({
      textScalingFactor,
      highContrast,
      enableAnimations,
      kdeglobals,
    });
  };
}

/** Windows: four HKCU values through `reg query`. Not run on a real Windows desktop yet. */
export const windowsBackend: A11yBackend = async (runner) => {
  const q = (key: string, name: string) =>
    output(runner, "reg", ["query", key, "/v", name]);
  const [textScaleFactor, highContrastFlags, enableTransparency, minAnimate] =
    await Promise.all([
      q("HKCU\\Software\\Microsoft\\Accessibility", "TextScaleFactor"),
      q("HKCU\\Control Panel\\Accessibility\\HighContrast", "Flags"),
      q(
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
        "EnableTransparency",
      ),
      q("HKCU\\Control Panel\\Desktop\\WindowMetrics", "MinAnimate"),
    ]);
  return parseWindowsA11y({
    textScaleFactor,
    highContrastFlags,
    enableTransparency,
    minAnimate,
  });
};

function readText(path: string): string | undefined {
  try {
    return Deno.readTextFileSync(path);
  } catch {
    return undefined;
  }
}

/** Programs through `Deno.Command` (Windows, which has no hidden-PTY path). */
class CommandProcessRunner implements CommandRunner {
  async run(
    program: string,
    args: string[],
    opts?: { timeoutMs?: number },
  ): Promise<{ code: number; out: string }> {
    const signal = AbortSignal.timeout(opts?.timeoutMs ?? RUN_TIMEOUT_MS);
    const r = await new Deno.Command(program, {
      args,
      stdout: "piped",
      stderr: "null",
      signal,
    }).output();
    return { code: r.code, out: new TextDecoder().decode(r.stdout) };
  }
}

/** The backend for `os`, or `null` where there is none. */
export function a11yBackend(os: string = Deno.build.os): A11yBackend | null {
  if (os === "darwin") return macBackend;
  if (os === "linux") return linuxBackend();
  if (os === "windows") return windowsBackend;
  return null;
}

/** Reads, deduplicated: a read while one runs or just after one answers that one. */
export class OsA11yReader {
  #backend: A11yBackend | null;
  #runner: CommandRunner;
  #now: () => number;
  #last: { at: number; value: Promise<OsA11y> } | null = null;

  constructor(opts: {
    backend: A11yBackend | null;
    runner: CommandRunner;
    now?: () => number;
  }) {
    this.#backend = opts.backend;
    this.#runner = opts.runner;
    this.#now = opts.now ?? Date.now;
  }

  read(): Promise<OsA11y> {
    const backend = this.#backend;
    if (!backend) return Promise.resolve({ ...UNKNOWN_A11Y });
    const now = this.#now();
    if (this.#last && now - this.#last.at < FRESH_MS) return this.#last.value;
    const value = backend(this.#runner).catch(() => ({ ...UNKNOWN_A11Y }));
    this.#last = { at: now, value };
    return value;
  }
}

let reader: OsA11yReader | null = null;

export default defineDesktopExtension({
  name: "a11y",
  setup: () => {
    reader = new OsA11yReader({
      backend: a11yBackend(),
      runner: Deno.build.os === "windows"
        ? new CommandProcessRunner()
        : new PtyRunner(),
    });
  },
  methods: {
    /** The OS's text size, contrast, transparency and motion settings, as now. */
    read: {
      input: emptyInput,
      handler: (): Promise<OsA11y> =>
        reader ? reader.read() : Promise.resolve({ ...UNKNOWN_A11Y }),
    },
  },
});
