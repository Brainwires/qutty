// Qutty as a document opener (desktop/file-associations.ts): local files the OS hands Qutty —
// double-clicked in Finder / Explorer / file manager, dragged onto the app icon, opened with
// "Open With → Qutty", or passed on a second-instance CLI launch — open in a Built-in Editor tile
// of the workspace window used last, brought to the front (or a new window when none is open).
//
// Mirrors `desktop/open-url.ts`: routes via `openUrlTarget` and pushes `{ openFile: path }` onto
// `DockCommandQueue` so even a window still loading receives it once and reloads never replay it.
//
// Pure over its dependencies (`tests/file_associations_test.ts`).

import type { OpenWebLinkDeps } from "./open-url.ts";
import { openUrlTarget } from "./open-url.ts";
import { resolvePath } from "../lib/links.ts";
import { homeDir, type HostOs, hostOs } from "./os/env.ts";

function envLocalHostnames(): readonly string[] {
  const out: string[] = [];
  for (const key of ["HOSTNAME", "HOST", "COMPUTERNAME"]) {
    try {
      const v = Deno.env.get(key)?.trim();
      if (v) out.push(v);
    } catch { /* ignore env read errors */ }
  }
  return out;
}

function stripLocalDomain(host: string): string {
  return host.toLowerCase().replace(/\.(local|lan)$/, "");
}

function isLocalFileHostname(
  hostname: string,
  os: HostOs,
  localHostnames: readonly string[],
): boolean {
  const h = hostname.toLowerCase();
  if (!h || h === "localhost" || h === "127.0.0.1" || h === "[::1]") {
    return true;
  }
  const bare = stripLocalDomain(h);
  for (const known of localHostnames) {
    const k = known.toLowerCase();
    if (h === k || bare === stripLocalDomain(k)) return true;
  }
  // On macOS, terminals (e.g. iTerm2 OSC 8 hyperlinks) commonly embed the machine's Bonjour/LAN
  // hostname (`file://My-Mac.local/Users/...` or `file://My-Mac.lan/Users/...` or single-label).
  if (
    os === "darwin" &&
    (!h.includes(".") || h.endsWith(".local") || h.endsWith(".lan"))
  ) {
    return true;
  }
  return false;
}

/** Convert a `file://` URL to a decoded local file path, or `null` if not a local file URL. */
export function fileUrlToLocalPath(
  raw: string,
  os: HostOs = hostOs,
  localHostnames: readonly string[] = envLocalHostnames(),
): string | null {
  if (!/^file:\/\//i.test(raw)) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "file:") return null;
  // Refuse remote UNC / non-local hostnames on ALL platforms (including Windows, preventing
  // NTLM credential leaks via `\\attacker\share`).
  if (!isLocalFileHostname(u.hostname, os, localHostnames)) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  if (!decoded || decoded.includes("\0")) return null;
  if (os === "windows") {
    // Strip leading slash before drive letter `/C:/foo` → `C:\foo`.
    const trimmed = /^\/[a-zA-Z]:/.test(decoded) ? decoded.slice(1) : decoded;
    return trimmed.replaceAll("/", "\\");
  }
  return decoded || null;
}

/**
 * Extract candidate local file paths from launch / second-instance CLI `args` (skipping flags,
 * `--flag=val`, and http(s) URLs; decoding `file://` URLs and resolving relative paths against
 * `cwd`).
 */
export function extractLaunchFilePaths(
  args: readonly string[],
  cwd: string | undefined,
  opts: { os?: HostOs; home?: string } = {},
): string[] {
  const os = opts.os ?? hostOs;
  const home = opts.home ?? homeDir();
  const out: string[] = [];
  let afterDoubleDash = false;
  for (const raw of args) {
    const arg = raw.trim();
    if (!arg) continue;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-")) continue;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(arg)) {
      const fromFileUrl = fileUrlToLocalPath(arg, os);
      if (fromFileUrl) out.push(fromFileUrl);
      continue;
    }
    const resolved = resolvePath(
      arg,
      cwd,
      home,
      os === "windows" ? "windows" : "posix",
    );
    if (resolved) out.push(resolved);
  }
  return out;
}

/** Injectable stat probe for {@linkcode openLocalFile}. */
export type OpenFileStatFn = (
  path: string,
) => Promise<{ isFile: boolean; mode: number | null } | null>;

async function realFileStat(
  path: string,
): Promise<{ isFile: boolean; mode: number | null } | null> {
  try {
    const s = await Deno.stat(path);
    return { isFile: s.isFile, mode: s.mode };
  } catch {
    return null;
  }
}

/** Minimal subset of `Deno.desktop` used to observe native `openfile` and `openurl` events. */
export interface DesktopOpenFileEventTarget {
  readonly launchUrls?: readonly string[];
  readonly launchFiles?: readonly string[];
  addEventListener?(type: string, listener: (event: Event) => void): void;
  removeEventListener?(type: string, listener: (event: Event) => void): void;
}

/**
 * Subscribe directly to `Deno.desktop`'s `openfile` and `openurl` events (and replay any
 * cold-start `launchUrls` `file://` links or `launchFiles`) so local files opened at launch or
 * while Qutty is running (including in tray mode with zero windows open, or `file://` URLs that
 * Denext's web-only `onOpenUrl` router ignores) always route through {@linkcode openLocalFile}.
 */
export function installDesktopOpenFileListeners(
  api: DesktopOpenFileEventTarget | undefined,
  onFile: (path: string) => void,
  os: HostOs = hostOs,
): () => void {
  if (!api) return () => {};
  // Cold-start `file://` URLs (dropped by Denext's http/https-only `onOpenUrl` router) and
  // cold-start `launchFiles` (queued on `DockCommandQueue` so tray / restored windows receive them).
  if (Array.isArray(api.launchUrls)) {
    for (const raw of api.launchUrls) {
      if (typeof raw !== "string") continue;
      const localPath = fileUrlToLocalPath(raw.trim(), os);
      if (localPath) onFile(localPath);
    }
  }
  if (Array.isArray(api.launchFiles)) {
    for (const raw of api.launchFiles) {
      if (typeof raw !== "string") continue;
      const trimmed = raw.trim();
      if (!trimmed) continue;
      onFile(fileUrlToLocalPath(trimmed, os) ?? trimmed);
    }
  }
  if (typeof api.addEventListener !== "function") return () => {};
  const onOpenFileEvent = (event: Event) => {
    const detail = (event as CustomEvent<{ path?: unknown }>).detail;
    const raw = typeof detail?.path === "string" ? detail.path.trim() : "";
    if (!raw) return;
    const path = fileUrlToLocalPath(raw, os) ?? raw;
    onFile(path);
  };
  const onOpenUrlEvent = (event: Event) => {
    const detail = (event as CustomEvent<{ url?: unknown }>).detail;
    const raw = typeof detail?.url === "string" ? detail.url.trim() : "";
    if (!raw) return;
    const localPath = fileUrlToLocalPath(raw, os);
    if (localPath) onFile(localPath);
  };
  api.addEventListener("openfile", onOpenFileEvent);
  api.addEventListener("openurl", onOpenUrlEvent);
  return () => {
    api.removeEventListener?.("openfile", onOpenFileEvent);
    api.removeEventListener?.("openurl", onOpenUrlEvent);
  };
}

/**
 * Route an OS-opened local document file `path` to the frontmost non-private workspace window
 * (bringing it forward, or opening a new window if none is open).
 *
 * Returns `false` if the file does not exist, is not a regular file, or looks like an executable
 * binary/installer that shouldn't be silently opened as a document.
 */
export async function openLocalFile(
  path: string,
  deps: OpenWebLinkDeps & { stat?: OpenFileStatFn },
): Promise<boolean> {
  const trimmed = path.trim();
  if (!trimmed || trimmed.includes("\0") || /^\\\\/.test(trimmed)) return false;
  const stat = deps.stat ?? realFileStat;
  const info = await stat(trimmed);
  if (!info?.isFile) return false;
  // Refuse binary executables, installers, and shared libraries (scripts with +x are fine to edit
  // in Qutty's code editor, since Qutty NEVER executes them — it only reads bytes into the editor).
  const baseName = trimmed.slice(
    Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1,
  );
  const normalizedName = baseName.replace(/:.*$/, "").replace(/[. ]+$/, "");
  if (
    /\.(app|dmg|pkg|mpkg|exe|msi|com|scr|dll|so|dylib)$/i.test(normalizedName)
  ) {
    return false;
  }
  const target = openUrlTarget(deps.registry, deps.windows);
  if (target.kind === "new") {
    const opened = deps.newWindow();
    if (opened === undefined) return false;
    deps.commands.push(opened, { openFile: trimmed });
    return true;
  }
  if (target.workspace !== undefined) deps.showWorkspace(target.workspace);
  else {
    try {
      const win = deps.windows.get(target.window);
      win?.show();
      win?.focus();
    } catch (err) {
      console.error("open file: could not bring the window forward", err);
    }
  }
  deps.commands.push(target.window, { openFile: trimmed });
  return true;
}
