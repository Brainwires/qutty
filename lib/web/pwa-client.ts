/**
 * Page-side client for Qutty's Installed PWAs (`desktop/pwa.ts`), plus a localStorage-backed
 * demo client for browser dev & Chromium E2E tests.
 *
 * Client-safe.
 *
 * @module
 */

import type {
  desktopExtension as DesktopExtension,
  onDesktopEvent as OnDesktopEvent,
} from "denext/desktop/client";
import type pwaExtension from "../../desktop/pwa.ts";
import {
  cleanPwaName,
  type InstalledPwa,
  pwaIdFromScope,
  type PwaInstallRequest,
  resolvePwaScope,
  sanitizeInstalledPwa,
  sanitizePwaColor,
  sanitizePwaDisplay,
  sanitizePwaIconDataUrl,
  sortInstalledPwas,
} from "./pwa.ts";
import { parseWebUrl } from "./url.ts";

/** What the page may ask of the `pwa` desktop extension. */
export interface PwaClient {
  /** All installed PWAs, most recently launched/installed first. */
  list(): Promise<InstalledPwa[]>;
  /** Fetch one installed PWA by ID (used by `/pwa?id=...`). */
  get(id: string): Promise<InstalledPwa | null>;
  /** Install (or update) a PWA and optionally create its OS app shortcut and launch it. */
  install(req: PwaInstallRequest): Promise<InstalledPwa>;
  /** Uninstall a PWA and remove its OS app shortcut. */
  uninstall(id: string): Promise<boolean>;
  /** Open (or focus) the standalone window for an installed PWA. */
  launch(id: string): Promise<boolean>;
  /** Reveal the Qutty Apps folder in Finder / Explorer / file manager. */
  revealAppsFolder(): Promise<void>;
  /** Subscribe to install/uninstall/launch updates across all windows. */
  onChanged(fn: (apps: InstalledPwa[]) => void): () => void;
}

/** Desktop client talking to `desktop/pwa.ts` over Denext's extension bridge. */
export function createDesktopPwa(
  desktopExtension: typeof DesktopExtension,
  onDesktopEvent: typeof OnDesktopEvent,
): PwaClient {
  const ext = desktopExtension<typeof pwaExtension>("pwa");
  return {
    list: () => ext.list({}),
    get: (id) => ext.get({ id }),
    install: (req) => ext.install(req),
    uninstall: (id) => ext.uninstall({ id }),
    launch: (id) => ext.launch({ id }),
    revealAppsFolder: () => ext.revealAppsFolder({}),
    onChanged: (fn) =>
      onDesktopEvent<{ apps?: InstalledPwa[] }>("pwa", "changed", (ev) => {
        if (Array.isArray(ev?.apps)) fn(ev.apps);
      }),
  };
}

const DEMO_STORAGE_KEY = "qutty.installedPwas.v1";

function readDemoPwas(): InstalledPwa[] {
  try {
    const raw = globalThis.localStorage?.getItem(DEMO_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: InstalledPwa[] = [];
    for (const item of parsed) {
      const clean = sanitizeInstalledPwa(item);
      if (clean) out.push(clean);
    }
    return sortInstalledPwas(out);
  } catch {
    return [];
  }
}

function writeDemoPwas(apps: InstalledPwa[]): void {
  try {
    globalThis.localStorage?.setItem(DEMO_STORAGE_KEY, JSON.stringify(apps));
  } catch {
    // Ignore storage quota errors in demo mode.
  }
}

/** Browser-demo / E2E PWA client backed by `localStorage`. */
export function demoPwaClient(): PwaClient {
  const listeners = new Set<(apps: InstalledPwa[]) => void>();
  const notify = (apps: InstalledPwa[]) => {
    for (const fn of [...listeners]) fn(apps);
  };
  return {
    list: () => Promise.resolve(readDemoPwas()),
    get: (id) =>
      Promise.resolve(readDemoPwas().find((a) => a.id === id) ?? null),
    install: (req) => {
      const start = parseWebUrl(req.startUrl);
      if (!start) return Promise.reject(new Error("Invalid PWA start URL"));
      const scope = resolvePwaScope(start.href, req.scope);
      const id = pwaIdFromScope(scope);
      const now = Date.now();
      const existing = readDemoPwas().filter((a) => a.id !== id);
      const entry: InstalledPwa = {
        id,
        name: cleanPwaName(req.name, start.hostname),
        startUrl: start.href,
        scope,
        origin: start.origin,
        host: start.hostname,
        display: sanitizePwaDisplay(req.display),
        ...(sanitizePwaColor(req.themeColor)
          ? { themeColor: sanitizePwaColor(req.themeColor) }
          : {}),
        ...(sanitizePwaColor(req.backgroundColor)
          ? { backgroundColor: sanitizePwaColor(req.backgroundColor) }
          : {}),
        ...(sanitizePwaIconDataUrl(req.iconDataUrl)
          ? { iconDataUrl: sanitizePwaIconDataUrl(req.iconDataUrl) }
          : {}),
        ...(req.manifestUrl && parseWebUrl(req.manifestUrl)
          ? { manifestUrl: req.manifestUrl }
          : {}),
        profile: req.profile?.trim() || "default",
        installedAt: now,
        lastLaunchedAt: req.openAfterInstall === false ? null : now,
      };
      const next = sortInstalledPwas([entry, ...existing]);
      writeDemoPwas(next);
      notify(next);
      return Promise.resolve(entry);
    },
    uninstall: (id) => {
      const cur = readDemoPwas();
      const next = cur.filter((a) => a.id !== id);
      if (next.length === cur.length) return Promise.resolve(false);
      writeDemoPwas(next);
      notify(next);
      return Promise.resolve(true);
    },
    launch: (id) => {
      const cur = readDemoPwas();
      const found = cur.find((a) => a.id === id);
      if (!found) return Promise.resolve(false);
      found.lastLaunchedAt = Date.now();
      const next = sortInstalledPwas(cur);
      writeDemoPwas(next);
      notify(next);
      return Promise.resolve(true);
    },
    revealAppsFolder: () => Promise.resolve(),
    onChanged: (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}
