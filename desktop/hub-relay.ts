// The agent hub's shims on Windows: the qutty-relay executable (tools/qutty-relay, a small Rust
// program), installed twice into `~/.qutty/bin` as `qutty-mcp.exe` and `qutty-hook.exe` (it picks
// its mode from its own name). macOS and Linux keep the bash shims (lib/hub/scripts.ts).
//
// Where the built relay is looked for, in order:
// 1. the package's own, beside its executable (`Qutty-x64.exe` and `qutty-relay.exe` in one
//    folder): scripts/package-windows.ts copies it into the bundle, as Denext puts the bundled
//    native libraries beside the `.exe` (`desktop.bundle.libraries`, which takes libraries only);
// 2. `QUTTY_RELAY` (a developer's build anywhere);
// 3. this checkout's `tools/qutty-relay/target/release/qutty-relay.exe`, where
//    `deno task relay:build` (cargo) puts it, found from this module's URL;
// 4. the same path under the working directory, when that is a Qutty checkout: `deno task desktop`
//    (`denext desktop run`) compiles the app into a temporary bundle, where the module's URL is
//    inside the bundle, and starts it in the project folder.
//
// For agents inside WSL with interop off (lib/hub/wsl.ts) the same program built for Linux
// (`deno task relay:build:linux`: `x86_64-unknown-linux-musl`, static) is copied, when it was
// built, to `~/.qutty/bin/linux/qutty-mcp` and `qutty-hook` ({@linkcode linuxRelayCandidates}:
// `QUTTY_RELAY_LINUX`, then the checkout's cargo output). Without it only interop works.
//
// Windows has no release yet (docs/windows.md); a local package carries the relay.
// Without a relay the hub still runs, and the tiles still get its environment, but no agent can
// reach it: the start logs how to build one.

import { renamePath, writeFileAtomic } from "./libc.ts";
import { removeFile } from "./os/remove.ts";
import { fileUrlPath } from "../lib/links.ts";
import { joinLike, parentDir } from "../lib/os-path.ts";

/** The relay's file name as cargo builds it on Windows. */
export const RELAY_EXE = "qutty-relay.exe";

/**
 * The relay a package carries beside its executable `execPath` (`Deno.execPath()`), or
 * `undefined` when there is no executable or it is the Deno CLI (`deno run`: its folder is not
 * Qutty's).
 */
export function bundledRelay(execPath: string | undefined): string | undefined {
  if (!execPath) return undefined;
  const name = execPath.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (name === "" || name === "deno" || name === "deno.exe") return undefined;
  return joinLike(parentDir(execPath), RELAY_EXE);
}

/** Where cargo puts the relay, under `tools/qutty-relay/target`: Windows' build. */
const RELAY_BUILD = ["release", RELAY_EXE];
/** The Linux build (`deno task relay:build:linux`), for WSL with interop off. */
const LINUX_RELAY_BUILD = [
  "x86_64-unknown-linux-musl",
  "release",
  "qutty-relay",
];

/** What the candidate lists are built from. */
export interface RelayLookup {
  /** The package's relay ({@linkcode bundledRelay}); the Windows build only. */
  bundled?: string;
  /** `QUTTY_RELAY` (`QUTTY_RELAY_LINUX` for the Linux one). */
  env?: string;
  /** This module's URL (`import.meta.url`): the checkout's cargo output is found from it. */
  moduleUrl?: string;
  /** The working directory, when it is a Qutty checkout ({@linkcode quttyCheckout}). */
  checkout?: string;
}

function candidates(opts: RelayLookup, build: readonly string[]): string[] {
  const out: string[] = [];
  if (opts.bundled) out.push(opts.bundled);
  if (opts.env && !out.includes(opts.env)) out.push(opts.env);
  if (opts.moduleUrl?.startsWith("file:")) {
    const path = fileUrlPath(
      new URL(
        `../tools/qutty-relay/target/${build.join("/")}`,
        opts.moduleUrl,
      ).href,
    );
    if (path && !out.includes(path)) out.push(path);
  }
  if (opts.checkout) {
    const path = joinLike(
      opts.checkout,
      "tools",
      "qutty-relay",
      "target",
      ...build,
    );
    if (!out.includes(path)) out.push(path);
  }
  return out;
}

/** Where the relay may be (see the module docs), first match wins. */
export function relayCandidates(opts: RelayLookup): string[] {
  return candidates(opts, RELAY_BUILD);
}

/** Where the Linux relay may be (for WSL with interop off), first match wins. */
export function linuxRelayCandidates(opts: RelayLookup): string[] {
  return candidates({ ...opts, bundled: undefined }, LINUX_RELAY_BUILD);
}

/** The real lookup for the Linux relay. */
export function defaultLinuxRelayCandidates(): string[] {
  return linuxRelayCandidates({
    env: readEnv("QUTTY_RELAY_LINUX"),
    moduleUrl: import.meta.url,
    checkout: quttyCheckout(),
  });
}

/**
 * `dir` (default: the working directory) when it is a Qutty checkout: its deno.json names the app
 * (`desktop.app.identifier` org.qutty.Qutty) and it has the relay's sources. `undefined` otherwise,
 * so a packaged app started in some other folder never takes a relay from there.
 */
export function quttyCheckout(dir?: string): string | undefined {
  try {
    const root = dir ?? Deno.cwd();
    const config = JSON.parse(
      Deno.readTextFileSync(joinLike(root, "deno.json")),
    );
    if (config?.desktop?.app?.identifier !== "org.qutty.Qutty") {
      return undefined;
    }
    const cargo = joinLike(root, "tools", "qutty-relay", "Cargo.toml");
    return Deno.statSync(cargo).isFile ? root : undefined;
  } catch {
    return undefined;
  }
}

function readBytes(path: string): Uint8Array | undefined {
  try {
    return Deno.readFileSync(path);
  } catch {
    return undefined;
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** What {@linkcode installRelay} did. */
export type RelayInstall =
  /** `kept`: older copies that were in use, left as they were. */
  | { ok: true; from: string; kept?: string[] }
  | { ok: false; reason: string };

/** The `<name>.old-…` copies moved aside beside `target`, by name. */
function asideCopies(target: string): string[] {
  const dir = parentDir(target);
  const prefix = `${target.slice(dir.length + 1)}.old-`;
  try {
    return [...Deno.readDirSync(dir)]
      .filter((e) => e.isFile && e.name.startsWith(prefix))
      .map((e) => joinLike(dir, e.name));
  } catch {
    return [];
  }
}

/**
 * Replace a copy that is in use. Windows refuses to overwrite or delete an executable that runs
 * (an agent's `qutty-mcp.exe` lives as long as its session, and kept shells carry sessions across
 * restarts), but it lets one be renamed: the running copy is moved aside to
 * `<name>.old-<pid>-<time>` and keeps running from there, and the new one takes its name. False
 * (and the old copy back in place) when that fails too.
 */
function replaceInUse(target: string, bytes: Uint8Array): boolean {
  const aside = `${target}.old-${Deno.pid}-${Date.now()}`;
  try {
    renamePath(target, aside);
  } catch {
    return false;
  }
  try {
    writeFileAtomic(target, bytes, 0o755);
    return true;
  } catch {
    try {
      renamePath(aside, target);
    } catch { /* the next start installs it */ }
    return false;
  }
}

/**
 * Copy the relay to each of `targets` (`qutty-mcp.exe`, `qutty-hook.exe`) unless it is there
 * already, byte for byte. A copy in use (an agent from an earlier run holds `qutty-mcp.exe` open)
 * cannot be overwritten on Windows: it is renamed aside and the new copy takes its place
 * ({@linkcode replaceInUse}); the copies moved aside by earlier starts are removed once nothing
 * runs them any more. Only when even the rename fails is the old copy kept (`kept`), and the next
 * start tries again.
 */
export function installRelay(
  targets: readonly string[],
  candidates: readonly string[] = relayCandidates({
    bundled: bundledRelay(readExecPath()),
    env: readEnv("QUTTY_RELAY"),
    moduleUrl: import.meta.url,
    checkout: quttyCheckout(),
  }),
): RelayInstall {
  let from: string | undefined;
  let bytes: Uint8Array | undefined;
  for (const c of candidates) {
    bytes = readBytes(c);
    if (bytes && bytes.length > 0) {
      from = c;
      break;
    }
  }
  if (!from || !bytes) {
    return {
      ok: false,
      reason: `no qutty-relay found (looked in ${
        candidates.join(", ") || "nothing"
      }); build it with \`deno task relay:build\` (needs Rust) or set QUTTY_RELAY`,
    };
  }
  const failed: string[] = [];
  for (const target of targets) {
    // Copies moved aside by an earlier start: removed once their agents have ended (a running
    // one cannot be deleted, and stays for the next start).
    for (const old of asideCopies(target)) removeFile(old);
    const have = readBytes(target);
    if (have && sameBytes(have, bytes)) continue;
    try {
      writeFileAtomic(target, bytes, 0o755);
    } catch (e) {
      if (replaceInUse(target, bytes)) continue;
      // In use and not even renamable: the old copy keeps serving (same protocol).
      failed.push(`${target}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (targets.some((t) => readBytes(t) === undefined)) {
    return {
      ok: false,
      reason: `cannot install the relay (${failed.join("; ")})`,
    };
  }
  return failed.length > 0
    ? { ok: true, from, kept: failed }
    : { ok: true, from };
}

/** `Deno.execPath()`, or `undefined` without the read grant it needs. */
function readExecPath(): string | undefined {
  try {
    return Deno.execPath();
  } catch {
    return undefined;
  }
}

function readEnv(name: string): string | undefined {
  try {
    return Deno.env.get(name) || undefined;
  } catch {
    return undefined;
  }
}
