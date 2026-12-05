// The Safari version a macOS web tile's user agent names (lib/web/user-agent.ts): read from
// Safari's `Info.plist`, else the OS's `SystemVersion.plist`, else a fixed fallback. The page asks
// for it through the `links` extension (`safariVersion`); the web trap self-test reads it here.
// Reading needs only the baseline's read permission (no `sys`: `Deno.osRelease` is not granted).

import { resolveSafariVersion } from "../lib/web/user-agent.ts";

/** The most a property list may be (bytes): both are a few KB. */
const MAX_PLIST = 256 * 1024;

function readSmall(path: string): string | undefined {
  try {
    if (Deno.statSync(path).size > MAX_PLIST) return undefined;
    return Deno.readTextFileSync(path);
  } catch {
    return undefined;
  }
}

let cached: string | undefined;

/** The installed Safari's `<major>.<minor>` (macOS; read once), `undefined` elsewhere. */
export function safariVersion(os: string = Deno.build.os): string | undefined {
  if (os !== "darwin") return undefined;
  return cached ??= resolveSafariVersion(readSmall);
}
