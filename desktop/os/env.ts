// The environment facts that differ by OS: the home folder, the PATH list separator, environment
// maps (case-insensitive names on Windows), the per-app data folder and the temp folder. Pure
// reads: nothing runs at import beyond `Deno.build.os`.
//
// Each function takes the OS (and an env reader) as defaulted parameters, so every branch is
// unit-tested on any machine (tests/os_env_test.ts).

/** The operating systems Qutty runs on (`Deno.build.os` spelling). */
export type HostOs = "darwin" | "linux" | "windows";

/** Reads one environment variable (undefined when unset or not permitted). */
export type EnvGet = (name: string) => string | undefined;

/** The running OS (anything that is not macOS or Windows is treated as Linux). */
export const hostOs: HostOs = Deno.build.os === "darwin"
  ? "darwin"
  : Deno.build.os === "windows"
  ? "windows"
  : "linux";

/** `Deno.env.get`, undefined without permission. */
function readEnv(name: string): string | undefined {
  try {
    return Deno.env.get(name);
  } catch {
    return undefined;
  }
}

/** A non-empty value, else undefined. */
function nonEmpty(v: string | undefined): string | undefined {
  return v ? v : undefined;
}

/**
 * The user's home folder: `$HOME` on macOS and Linux, `%USERPROFILE%` on Windows (`$HOME` there
 * only as a fallback: Git Bash and MSYS set one). Undefined when unknown; callers keep their own
 * fallbacks.
 */
export function homeDir(
  os: HostOs = hostOs,
  get: EnvGet = readEnv,
): string | undefined {
  if (os !== "windows") return get("HOME");
  return nonEmpty(get("USERPROFILE")) ?? nonEmpty(get("HOME"));
}

/** The separator of a PATH-style list: `;` on Windows, `:` elsewhere. */
export function pathDelimiterOf(os: HostOs): ":" | ";" {
  return os === "windows" ? ";" : ":";
}

/** The running OS's PATH-style list separator. */
export const pathDelimiter: ":" | ";" = pathDelimiterOf(hostOs);

/**
 * The key `env` already uses for `name`: the exact name elsewhere, and on Windows (where
 * variable names are case-insensitive) the first existing key that matches ignoring case, so
 * `PATH` finds `Path`. `name` itself when there is none.
 */
export function envKey(
  env: Record<string, string>,
  name: string,
  os: HostOs = hostOs,
): string {
  if (os !== "windows" || name in env) return name;
  const upper = name.toUpperCase();
  return Object.keys(env).find((k) => k.toUpperCase() === upper) ?? name;
}

/**
 * `base` with `extra` laid over it, as a new object. On Windows names compare without case: a key
 * of `extra` replaces `base`'s value under `base`'s spelling (`PATH` over `Path` stays one
 * `Path` key), and duplicate spellings within `base` collapse to the first spelling, last value.
 * Elsewhere it is a plain `{ ...base, ...extra }`.
 */
export function mergeEnv(
  base: Readonly<Record<string, string>>,
  extra: Readonly<Record<string, string>>,
  os: HostOs = hostOs,
): Record<string, string> {
  if (os !== "windows") return { ...base, ...extra };
  const out: Record<string, string> = {};
  const spelling = new Map<string, string>();
  for (const src of [base, extra]) {
    for (const [k, v] of Object.entries(src)) {
      const upper = k.toUpperCase();
      const key = spelling.get(upper) ?? k;
      spelling.set(upper, key);
      out[key] = v;
    }
  }
  return out;
}

/** `parts` joined with the OS's path separator. */
function joinFor(os: HostOs, ...parts: string[]): string {
  return parts.join(os === "windows" ? "\\" : "/");
}

/**
 * The per-app data folder for `identifier`, as Denext computes `host.appSupportDir`
 * (src/desktop/app-dirs.ts `osDataDir`): `~/Library/Application Support/<id>` on macOS,
 * `%APPDATA%\<id>` on Windows, `$XDG_DATA_HOME/<id>` (else `~/.local/share/<id>`) on Linux.
 * An extension's `setup` should use `host.appSupportDir`; this is for code without a host (the
 * hub's children, scripts, tests). Undefined when the home folder is unknown.
 */
export function appSupportDir(
  identifier: string,
  os: HostOs = hostOs,
  get: EnvGet = readEnv,
): string | undefined {
  const home = homeDir(os, get);
  if (os === "windows") {
    const appData = nonEmpty(get("APPDATA")) ??
      (home ? joinFor(os, home, "AppData", "Roaming") : undefined);
    return appData ? joinFor(os, appData, identifier) : undefined;
  }
  if (os === "darwin") {
    return home
      ? joinFor(os, home, "Library", "Application Support", identifier)
      : undefined;
  }
  const data = nonEmpty(get("XDG_DATA_HOME")) ??
    (home ? joinFor(os, home, ".local", "share") : undefined);
  return data ? joinFor(os, data, identifier) : undefined;
}

/**
 * The temp folder: `%TEMP%` (else `%TMP%`, else `%LOCALAPPDATA%\Temp`) on Windows; `/tmp` on
 * macOS and Linux, deliberately not `$TMPDIR` (macOS's is a long /var/folders path, and the unix
 * sockets made under it must fit `sun_path`'s 104 bytes).
 */
export function tempDir(
  os: HostOs = hostOs,
  get: EnvGet = readEnv,
): string {
  if (os !== "windows") return "/tmp";
  const local = nonEmpty(get("LOCALAPPDATA"));
  return nonEmpty(get("TEMP")) ?? nonEmpty(get("TMP")) ??
    (local ? joinFor(os, local, "Temp") : "C:\\Windows\\Temp");
}
