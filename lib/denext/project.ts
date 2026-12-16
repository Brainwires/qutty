/**
 * Pure Denext project scanner, config/extension parser, route explorer builder,
 * health analyzer, and Denext IDE tile state helpers.
 *
 * Client-safe and pure (no Deno I/O).
 *
 * @module
 */

import { toSlashes } from "../os-path.ts";

// ---------------------------------------------------------------------------------------------
// Tile state & sanitizers
// ---------------------------------------------------------------------------------------------

export type DenextTileTab = "routes" | "extensions" | "config" | "tasks";

export interface DenextTile {
  cwd?: string;
  tab?: DenextTileTab;
}

const VALID_TABS = new Set<DenextTileTab>([
  "routes",
  "extensions",
  "config",
  "tasks",
]);

export function sanitizeDenextTile(raw: unknown): DenextTile | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const cwd = typeof r.cwd === "string"
    ? r.cwd.replace(/\0/g, "").trim().slice(0, 4096)
    : undefined;
  const tab =
    typeof r.tab === "string" && VALID_TABS.has(r.tab as DenextTileTab)
      ? r.tab as DenextTileTab
      : "routes";
  return {
    ...(cwd ? { cwd } : {}),
    tab,
  };
}

export function denextTitle(tile: DenextTile): string {
  if (!tile.cwd) return "Denext IDE";
  const cleaned = toSlashes(tile.cwd).replace(/\/+$/, "");
  const idx = cleaned.lastIndexOf("/");
  const base = idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
  return base ? `Denext — ${base}` : "Denext IDE";
}

// ---------------------------------------------------------------------------------------------
// Project inspection data model
// ---------------------------------------------------------------------------------------------

export type DenextRouteKind =
  | "page"
  | "layout"
  | "api"
  | "middleware"
  | "error"
  | "loading"
  | "island"
  | "component";

export interface DenextRouteEntry {
  filePath: string;
  absPath: string;
  pattern: string;
  kind: DenextRouteKind;
  router: "app" | "pages";
  methods?: string[];
}

export interface DenextExtensionEntry {
  filePath: string;
  absPath: string;
  name: string;
  methods: string[];
  isExtension: boolean;
  registered?: boolean;
}

export type DenextTaskCategory =
  | "dev"
  | "build"
  | "check"
  | "test"
  | "package"
  | "other";

export interface DenextTaskEntry {
  name: string;
  command: string;
  category: DenextTaskCategory;
}

export interface DenextCapabilityFlag {
  key: string;
  label: string;
  enabled: boolean;
  detail?: string;
}

export interface DenextConfigInfo {
  configPath?: string;
  denoJsonPath?: string;
  appName?: string;
  appIdentifier?: string;
  appVersion?: string;
  denextVersion?: string;
  runtimeVersion?: string;
  windowTitle?: string;
  windowSize?: string;
  titleBar?: string;
  devPort: number;
  devUrl: string;
  registeredExtensions: string[];
  sidecars: string[];
  capabilities: DenextCapabilityFlag[];
}

export interface DenextHealthItem {
  severity: "ok" | "warn" | "error";
  message: string;
}

export interface DenextProjectSummary {
  cwd: string;
  detected: boolean;
  reason?: string;
  config: DenextConfigInfo;
  tasks: DenextTaskEntry[];
  routes: DenextRouteEntry[];
  extensions: DenextExtensionEntry[];
  health: DenextHealthItem[];
  inspectedAt: number;
}

export interface DenextTaskRunResult {
  ok: boolean;
  task: string;
  command: string;
  code: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  error?: string;
}

export interface DenextCommandPlan {
  task: string;
  args: string[];
  display: string;
}

// ---------------------------------------------------------------------------------------------
// Comment stripping (string-literal safe, AST-free)
// ---------------------------------------------------------------------------------------------

/**
 * Strip `//` and `/* ... *\/` comments from JS/TS/JSONC source while preserving string literals
 * (`"`, `'`, `` ` ``). Keeps newlines intact so line structure stays predictable.
 */
export function stripComments(source: string): string {
  let out = "";
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    const next = i + 1 < n ? source[i + 1] : "";
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = source[i];
        out += c;
        if (c === "\\" && i + 1 < n) {
          out += source[i + 1];
          i += 2;
          continue;
        }
        i++;
        if (c === quote) break;
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n) {
        if (source[i] === "*" && source[i + 1] === "/") {
          i += 2;
          break;
        }
        if (source[i] === "\n") out += "\n";
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Extract the brace-delimited body `{ ... }` starting at `openBraceIdx`, or `undefined`. */
function extractBraceBlock(
  source: string,
  openBraceIdx: number,
): { body: string; end: number } | undefined {
  if (source[openBraceIdx] !== "{") return undefined;
  let depth = 0;
  let i = openBraceIdx;
  const n = source.length;
  while (i < n) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      i++;
      while (i < n) {
        if (source[i] === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return { body: source.slice(openBraceIdx + 1, i), end: i + 1 };
      }
    }
    i++;
  }
  return undefined;
}

/** Find a named object literal property (`key: { ... }`) in comment-stripped JS/TS. */
function findNamedObjectBlock(
  source: string,
  key: string,
): string | undefined {
  const re = new RegExp(`(?:^|[,{\\s])${key}\\s*:\\s*\\{`, "m");
  const m = re.exec(source);
  if (!m) return undefined;
  const braceIdx = m.index + m[0].length - 1;
  return extractBraceBlock(source, braceIdx)?.body;
}

/** Find a named array literal (`key: [ ... ]`) in comment-stripped JS/TS. */
function findNamedArrayBlock(
  source: string,
  key: string,
): string | undefined {
  const re = new RegExp(`(?:^|[,{\\s])${key}\\s*:\\s*\\[`, "m");
  const m = re.exec(source);
  if (!m) return undefined;
  const openIdx = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = openIdx; i < source.length; i++) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      i++;
      while (i < source.length) {
        if (source[i] === "\\" && i + 1 < source.length) {
          i += 2;
          continue;
        }
        if (source[i] === quote) break;
        i++;
      }
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) return source.slice(openIdx + 1, i);
    }
  }
  return undefined;
}

function readStringProp(source: string, key: string): string | undefined {
  const re = new RegExp(
    `(?:^|[,{\\s])${key}\\s*:\\s*(?:"([^"\\r\\n]+)"|'([^'\\r\\n]+)')`,
    "m",
  );
  const m = re.exec(source);
  return m ? (m[1] ?? m[2]) : undefined;
}

function readNumberProp(source: string, key: string): number | undefined {
  const re = new RegExp(`(?:^|[,{\\s])${key}\\s*:\\s*(\\d+(?:_\\d+)*)`, "m");
  const m = re.exec(source);
  if (!m) return undefined;
  const num = Number(m[1].replaceAll("_", ""));
  return Number.isFinite(num) ? num : undefined;
}

function readBoolProp(source: string, key: string): boolean | undefined {
  const re = new RegExp(`(?:^|[,{\\s])${key}\\s*:\\s*(true|false)\\b`, "m");
  const m = re.exec(source);
  return m ? m[1] === "true" : undefined;
}

// ---------------------------------------------------------------------------------------------
// deno.json / deno.jsonc parser
// ---------------------------------------------------------------------------------------------

export interface ParsedDenoJson {
  appName?: string;
  appIdentifier?: string;
  appVersion?: string;
  denextVersion?: string;
  runtimeVersion?: string;
  hasDenext: boolean;
  tasks: DenextTaskEntry[];
  devPort?: number;
}

export function classifyTaskCategory(
  name: string,
  command: string,
): DenextTaskCategory {
  const lower = name.toLowerCase();
  const cmd = command.toLowerCase();
  if (
    lower === "dev" || lower.endsWith(":dev") || lower === "start" ||
    lower === "desktop" || /\bdev\b/.test(lower)
  ) {
    return "dev";
  }
  if (
    lower.includes("package") || lower === "install" || lower === "export" ||
    lower.includes("scripts") || cmd.includes("desktop package")
  ) {
    return "package";
  }
  if (
    lower === "build" || lower.endsWith(":build") || cmd.includes(" build ")
  ) {
    return "build";
  }
  if (
    lower === "check" || lower === "lint" || lower === "fmt" ||
    lower === "fallow" || lower === "typecheck"
  ) {
    return "check";
  }
  if (lower === "test" || lower.startsWith("test:")) {
    return "test";
  }
  return "other";
}

function extractDenextSpecVersion(spec: string): string | undefined {
  const m = /@denext\/denext@([^/\s"']+)/.exec(spec);
  return m?.[1];
}

function extractPortFromCommand(cmd: string): number | undefined {
  const m = /(?:--port|-p)(?:=|\s+)(\d{2,5})\b|\bPORT=(\d{2,5})\b/.exec(cmd);
  const raw = m?.[1] ?? m?.[2];
  if (!raw) return undefined;
  const p = Number(raw);
  return Number.isInteger(p) && p >= 1 && p <= 65535 ? p : undefined;
}

export function parseDenoJson(text: string): ParsedDenoJson {
  const empty: ParsedDenoJson = { hasDenext: false, tasks: [] };
  let raw: unknown;
  try {
    // Strip JSONC comments and trailing commas before closing brackets/braces.
    const cleaned = stripComments(text).replace(/,\s*([}\]])/g, "$1");
    raw = JSON.parse(cleaned);
  } catch {
    return empty;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return empty;
  const obj = raw as Record<string, unknown>;

  const desktop = obj.desktop && typeof obj.desktop === "object"
    ? obj.desktop as Record<string, unknown>
    : undefined;
  const desktopApp = desktop?.app && typeof desktop.app === "object"
    ? desktop.app as Record<string, unknown>
    : undefined;
  const denextObj = obj.denext && typeof obj.denext === "object"
    ? obj.denext as Record<string, unknown>
    : undefined;
  const runtimeObj = denextObj?.runtime && typeof denextObj.runtime === "object"
    ? denextObj.runtime as Record<string, unknown>
    : undefined;
  const compiler =
    obj.compilerOptions && typeof obj.compilerOptions === "object"
      ? obj.compilerOptions as Record<string, unknown>
      : undefined;
  const imports = obj.imports && typeof obj.imports === "object"
    ? obj.imports as Record<string, unknown>
    : undefined;
  const tasksRaw = obj.tasks && typeof obj.tasks === "object"
    ? obj.tasks as Record<string, unknown>
    : undefined;

  let denextVersion: string | undefined;
  let hasDenext = compiler?.jsxImportSource === "denext" ||
    denextObj !== undefined;

  if (imports) {
    for (const [key, val] of Object.entries(imports)) {
      if (typeof val !== "string") continue;
      if (
        key === "denext" || key.startsWith("denext/") ||
        val.includes("@denext/denext")
      ) {
        hasDenext = true;
        if (!denextVersion) {
          denextVersion = extractDenextSpecVersion(val);
        }
      }
    }
  }

  const tasks: DenextTaskEntry[] = [];
  let devPort: number | undefined;
  if (tasksRaw) {
    for (const [name, val] of Object.entries(tasksRaw)) {
      const command = typeof val === "string"
        ? val
        : val && typeof val === "object" &&
            typeof (val as Record<string, unknown>).command === "string"
        ? (val as Record<string, unknown>).command as string
        : undefined;
      if (!command) continue;
      if (command.includes("@denext/denext") || command.includes("denext")) {
        hasDenext = true;
        if (!denextVersion) {
          denextVersion = extractDenextSpecVersion(command);
        }
      }
      const category = classifyTaskCategory(name, command);
      if (category === "dev" && devPort === undefined) {
        devPort = extractPortFromCommand(command);
      }
      tasks.push({ name, command, category });
    }
  }

  const appName = typeof desktopApp?.name === "string"
    ? desktopApp.name
    : typeof obj.name === "string"
    ? obj.name
    : undefined;
  const appIdentifier = typeof desktopApp?.identifier === "string"
    ? desktopApp.identifier
    : undefined;
  const appVersion = typeof obj.version === "string" ? obj.version : undefined;
  const runtimeVersion = typeof runtimeObj?.version === "string"
    ? runtimeObj.version
    : undefined;

  return {
    ...(appName ? { appName } : {}),
    ...(appIdentifier ? { appIdentifier } : {}),
    ...(appVersion ? { appVersion } : {}),
    ...(denextVersion ? { denextVersion } : {}),
    ...(runtimeVersion ? { runtimeVersion } : {}),
    hasDenext,
    tasks,
    ...(devPort !== undefined ? { devPort } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// denext.config.ts / .js parser
// ---------------------------------------------------------------------------------------------

export interface ParsedDenextConfig {
  appName?: string;
  appIdentifier?: string;
  windowTitle?: string;
  windowSize?: string;
  titleBar?: string;
  devPort?: number;
  registeredExtensions: string[];
  sidecars: string[];
  capabilities: DenextCapabilityFlag[];
}

export function parseDenextConfig(text: string): ParsedDenextConfig {
  const clean = stripComments(text);
  const desktopBlock = findNamedObjectBlock(clean, "desktop") ?? clean;
  const appBlock = findNamedObjectBlock(desktopBlock, "app") ?? "";
  const windowBlock = findNamedObjectBlock(desktopBlock, "window") ?? "";
  const capsBlock = findNamedObjectBlock(desktopBlock, "capabilities") ?? "";
  const webViewsBlock = findNamedObjectBlock(desktopBlock, "webViews");
  const webViewsBool = readBoolProp(desktopBlock, "webViews");
  const trayBlock = findNamedObjectBlock(desktopBlock, "tray");
  const trayBool = readBoolProp(desktopBlock, "tray");
  const autoUpdateBlock = findNamedObjectBlock(desktopBlock, "autoUpdate") ??
    findNamedObjectBlock(desktopBlock, "updater");
  const autoUpdateBool = readBoolProp(desktopBlock, "autoUpdate") ??
    readBoolProp(desktopBlock, "updater");

  const appName = readStringProp(appBlock, "name");
  const appIdentifier = readStringProp(appBlock, "identifier");
  const windowTitle = readStringProp(windowBlock, "title");
  const winW = readNumberProp(windowBlock, "width");
  const winH = readNumberProp(windowBlock, "height");
  const windowSize = winW && winH ? `${winW}×${winH}` : undefined;
  const titleBar = readStringProp(desktopBlock, "titleBar");
  const devPort = readNumberProp(clean, "port");

  const extArr = findNamedArrayBlock(capsBlock, "extensions") ?? "";
  const registeredExtensions: string[] = [];
  for (const m of extArr.matchAll(/["']([^"']+)["']/g)) {
    const entry = m[1].trim();
    if (entry) registeredExtensions.push(entry);
  }

  const sidecarsArr = findNamedArrayBlock(desktopBlock, "sidecars") ?? "";
  const sidecars: string[] = [];
  for (const m of sidecarsArr.matchAll(/name\s*:\s*["']([^"']+)["']/g)) {
    const name = m[1].trim();
    if (name) sidecars.push(name);
  }

  const webViewDetails: string[] = [];
  if (webViewsBlock) {
    const limit = readNumberProp(webViewsBlock, "limit");
    if (limit !== undefined) webViewDetails.push(`limit ${limit}`);
    if (readBoolProp(webViewsBlock, "allowFileUrls")) {
      webViewDetails.push("file://");
    }
    if (readBoolProp(webViewsBlock, "allowInspectable")) {
      webViewDetails.push("devtools");
    }
    if (readBoolProp(webViewsBlock, "allowCertBypass")) {
      webViewDetails.push("cert-bypass");
    }
  }

  const hasPasskeysExt = registeredExtensions.some((e) =>
    e.toLowerCase().includes("passkey")
  );
  const passkeysEnabled = readBoolProp(capsBlock, "passkeys") === true ||
    findNamedObjectBlock(capsBlock, "passkeys") !== undefined ||
    hasPasskeysExt;

  const hasUpdatesExt = registeredExtensions.some((e) =>
    e.toLowerCase().includes("update")
  );
  const autoUpdateEnabled = autoUpdateBool === true ||
    autoUpdateBlock !== undefined || hasUpdatesExt;

  const keepAlive = readBoolProp(appBlock, "keepAlive") === true;
  const trayEnabled = trayBool === true || trayBlock !== undefined || keepAlive;

  const micEnabled = readBoolProp(capsBlock, "microphone") === true ||
    findNamedObjectBlock(capsBlock, "microphone") !== undefined;

  const capabilities: DenextCapabilityFlag[] = [
    {
      key: "webViews",
      label: "WebViews",
      enabled: webViewsBool === true || webViewsBlock !== undefined,
      ...(webViewDetails.length > 0
        ? { detail: webViewDetails.join(", ") }
        : {}),
    },
    {
      key: "sidecars",
      label: "Sidecars",
      enabled: sidecars.length > 0,
      ...(sidecars.length > 0 ? { detail: sidecars.join(", ") } : {}),
    },
    {
      key: "passkeys",
      label: "Passkeys / WebAuthn",
      enabled: passkeysEnabled,
      ...(hasPasskeysExt ? { detail: "extension" } : {}),
    },
    {
      key: "autoUpdate",
      label: "Auto-Update",
      enabled: autoUpdateEnabled,
      ...(hasUpdatesExt && !autoUpdateBlock ? { detail: "extension" } : {}),
    },
    {
      key: "tray",
      label: "System Tray",
      enabled: trayEnabled,
      ...(keepAlive && !trayBlock && !trayBool ? { detail: "keepAlive" } : {}),
    },
    {
      key: "notifications",
      label: "Notifications",
      enabled: readBoolProp(capsBlock, "notifications") === true,
    },
    {
      key: "secureStore",
      label: "Secure Store",
      enabled: readBoolProp(capsBlock, "secureStore") === true ||
        findNamedObjectBlock(capsBlock, "secureStore") !== undefined,
    },
    {
      key: "dialogs",
      label: "Native Dialogs",
      enabled: readBoolProp(capsBlock, "dialogs") === true,
    },
    {
      key: "microphone",
      label: "Microphone",
      enabled: micEnabled,
    },
    {
      key: "systemStats",
      label: "System Stats",
      enabled: readBoolProp(capsBlock, "systemStats") === true,
    },
    {
      key: "webBrowser",
      label: "Default Browser",
      enabled: readBoolProp(appBlock, "webBrowser") === true,
    },
    {
      key: "singleInstance",
      label: "Single Instance",
      enabled: readBoolProp(appBlock, "singleInstance") === true,
    },
  ];

  return {
    ...(appName ? { appName } : {}),
    ...(appIdentifier ? { appIdentifier } : {}),
    ...(windowTitle ? { windowTitle } : {}),
    ...(windowSize ? { windowSize } : {}),
    ...(titleBar ? { titleBar } : {}),
    ...(devPort !== undefined ? { devPort } : {}),
    registeredExtensions,
    sidecars,
    capabilities,
  };
}

// ---------------------------------------------------------------------------------------------
// Route Explorer derivation (app/ & pages/)
// ---------------------------------------------------------------------------------------------

const ROUTE_EXT_RE = /\.(tsx|ts|jsx|js|mdx|md)$/i;
const IGNORED_FILE_RE = /(?:_test|\.test|\.spec|\.d)\.(ts|tsx|js|jsx)$/i;
const HTTP_METHODS = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
] as const;

function extractApiMethods(source?: string): string[] {
  if (!source) return [];
  const clean = stripComments(source);
  const found: string[] = [];
  for (const method of HTTP_METHODS) {
    const re = new RegExp(
      `export\\s+(?:async\\s+)?(?:function|const|let|var)\\s+${method}\\b`,
    );
    if (re.test(clean)) found.push(method);
  }
  return found;
}

function normalizeRouteSegments(segments: readonly string[]): string {
  // Strip App Router route groups `(group)` and parallel route slots `@slot`.
  const filtered = segments.filter((seg) =>
    seg.length > 0 && !(/^\(.+\)$/.test(seg)) && !seg.startsWith("@")
  );
  return filtered.length === 0 ? "/" : `/${filtered.join("/")}`;
}

export interface RouteFileInput {
  /** Workspace-relative path (POSIX or Windows separators). */
  filePath: string;
  absPath: string;
  source?: string;
}

export function classifyRouteFile(
  input: RouteFileInput,
): DenextRouteEntry | undefined {
  const rel = toSlashes(input.filePath).replace(/^\.\//, "");
  if (!ROUTE_EXT_RE.test(rel) || IGNORED_FILE_RE.test(rel)) return undefined;

  const isApp = rel.startsWith("app/");
  const isPages = rel.startsWith("pages/");
  if (!isApp && !isPages) return undefined;

  const router: "app" | "pages" = isApp ? "app" : "pages";
  const inner = rel.slice(isApp ? 4 : 6);
  const noExt = inner.replace(ROUTE_EXT_RE, "");
  const parts = noExt.split("/");
  const base = parts.at(-1) ?? "";
  const dirSegments = parts.slice(0, -1);

  if (router === "app") {
    if (base === "page") {
      return {
        filePath: rel,
        absPath: input.absPath,
        pattern: normalizeRouteSegments(dirSegments),
        kind: "page",
        router,
      };
    }
    if (base === "layout" || base === "template") {
      return {
        filePath: rel,
        absPath: input.absPath,
        pattern: normalizeRouteSegments(dirSegments),
        kind: "layout",
        router,
      };
    }
    if (base === "route" || dirSegments[0] === "api") {
      const segs = base === "route" || base === "index"
        ? dirSegments
        : [...dirSegments, base];
      const methods = extractApiMethods(input.source);
      return {
        filePath: rel,
        absPath: input.absPath,
        pattern: normalizeRouteSegments(segs),
        kind: "api",
        router,
        ...(methods.length > 0 ? { methods } : {}),
      };
    }
    if (base === "middleware" || base === "_middleware") {
      return {
        filePath: rel,
        absPath: input.absPath,
        pattern: normalizeRouteSegments(dirSegments),
        kind: "middleware",
        router,
      };
    }
    if (base === "error" || base === "global-error" || base === "not-found") {
      return {
        filePath: rel,
        absPath: input.absPath,
        pattern: normalizeRouteSegments(dirSegments),
        kind: "error",
        router,
      };
    }
    if (base === "loading") {
      return {
        filePath: rel,
        absPath: input.absPath,
        pattern: normalizeRouteSegments(dirSegments),
        kind: "loading",
        router,
      };
    }
    const isIsland = dirSegments.includes("islands") ||
      base.endsWith(".island") ||
      (input.source !== undefined &&
        /^\s*["']use client["']\s*;?/m.test(input.source));
    if (isIsland) {
      return {
        filePath: rel,
        absPath: input.absPath,
        pattern: normalizeRouteSegments([...dirSegments, base]),
        kind: "island",
        router,
      };
    }
    return {
      filePath: rel,
      absPath: input.absPath,
      pattern: normalizeRouteSegments([...dirSegments, base]),
      kind: "component",
      router,
    };
  }

  // Pages router (`pages/...`)
  if (base === "_app" || base === "_document" || base === "_layout") {
    return {
      filePath: rel,
      absPath: input.absPath,
      pattern: normalizeRouteSegments(dirSegments),
      kind: "layout",
      router,
    };
  }
  if (base === "_error" || base === "404" || base === "500") {
    return {
      filePath: rel,
      absPath: input.absPath,
      pattern: base === "_error"
        ? normalizeRouteSegments(dirSegments)
        : `/${base}`,
      kind: "error",
      router,
    };
  }
  if (base === "_middleware" || base === "middleware") {
    return {
      filePath: rel,
      absPath: input.absPath,
      pattern: normalizeRouteSegments(dirSegments),
      kind: "middleware",
      router,
    };
  }
  if (dirSegments[0] === "api") {
    const segs = base === "index" ? dirSegments : [...dirSegments, base];
    const methods = extractApiMethods(input.source);
    return {
      filePath: rel,
      absPath: input.absPath,
      pattern: normalizeRouteSegments(segs),
      kind: "api",
      router,
      ...(methods.length > 0 ? { methods } : {}),
    };
  }
  const segs = base === "index" ? dirSegments : [...dirSegments, base];
  return {
    filePath: rel,
    absPath: input.absPath,
    pattern: normalizeRouteSegments(segs),
    kind: "page",
    router,
  };
}

const ROUTE_KIND_ORDER: Record<DenextRouteKind, number> = {
  page: 0,
  api: 1,
  layout: 2,
  middleware: 3,
  error: 4,
  loading: 5,
  island: 6,
  component: 7,
};

export function deriveRouteEntries(
  files: readonly RouteFileInput[],
): DenextRouteEntry[] {
  const out: DenextRouteEntry[] = [];
  for (const f of files) {
    const entry = classifyRouteFile(f);
    if (entry) out.push(entry);
  }
  out.sort((a, b) =>
    ROUTE_KIND_ORDER[a.kind] - ROUTE_KIND_ORDER[b.kind] ||
    a.pattern.localeCompare(b.pattern) ||
    a.filePath.localeCompare(b.filePath)
  );
  return out;
}

// ---------------------------------------------------------------------------------------------
// Desktop Extension parser (`desktop/*.ts`)
// ---------------------------------------------------------------------------------------------

/** Extract top-level property names inside an object literal body. */
function extractTopLevelObjectKeys(objectBody: string): string[] {
  const keys: string[] = [];
  let depth = 0;
  let i = 0;
  const n = objectBody.length;
  let expectingKey = true;

  while (i < n) {
    const ch = objectBody[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      if (depth === 0 && expectingKey) {
        const quote = ch;
        let j = i + 1;
        while (j < n) {
          if (objectBody[j] === "\\" && j + 1 < n) {
            j += 2;
            continue;
          }
          if (objectBody[j] === quote) break;
          j++;
        }
        const candidate = objectBody.slice(i + 1, j);
        let k = j + 1;
        while (k < n && /\s/.test(objectBody[k])) k++;
        if (objectBody[k] === ":" || objectBody[k] === "(") {
          if (candidate) keys.push(candidate);
          expectingKey = false;
        }
        i = j + 1;
        continue;
      }
      const quote = ch;
      i++;
      while (i < n) {
        if (objectBody[i] === "\\" && i + 1 < n) {
          i += 2;
          continue;
        }
        if (objectBody[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === "{" || ch === "[" || ch === "(") {
      depth++;
      i++;
      continue;
    }
    if (ch === "}" || ch === "]" || ch === ")") {
      if (depth > 0) depth--;
      i++;
      continue;
    }
    if (depth === 0 && ch === ",") {
      expectingKey = true;
      i++;
      continue;
    }
    if (depth === 0 && expectingKey && /[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(objectBody[j])) j++;
      const word = objectBody.slice(i, j);
      let k = j;
      while (k < n && /\s/.test(objectBody[k])) k++;
      // Handle `async foo(...)` shorthand method
      if (word === "async" && /[A-Za-z_$]/.test(objectBody[k] ?? "")) {
        i = k;
        continue;
      }
      if (
        objectBody[k] === ":" || objectBody[k] === "(" ||
        objectBody[k] === "," || objectBody[k] === "}"
      ) {
        keys.push(word);
        expectingKey = false;
      }
      i = j;
      continue;
    }
    i++;
  }
  return keys;
}

export function parseDesktopExtensionSource(
  filePath: string,
  absPath: string,
  source: string,
  registeredPaths: readonly string[] = [],
): DenextExtensionEntry {
  const rel = toSlashes(filePath).replace(/^\.\//, "");
  const clean = stripComments(source);
  const stem = rel.slice(rel.lastIndexOf("/") + 1).replace(
    /\.(ts|js|mjs)$/,
    "",
  );

  const callMatch = /defineDesktopExtension\s*(?:<[^>]*>)?\s*\(\s*\{/.exec(
    clean,
  );
  const normalizedRegistered = new Set(
    registeredPaths.map((p) => toSlashes(p).replace(/^\.\//, "")),
  );
  const registered = registeredPaths.length > 0
    ? normalizedRegistered.has(rel)
    : undefined;

  if (!callMatch) {
    return {
      filePath: rel,
      absPath,
      name: stem,
      methods: [],
      isExtension: false,
      ...(registered !== undefined ? { registered } : {}),
    };
  }

  const braceIdx = callMatch.index + callMatch[0].length - 1;
  const extBlock = extractBraceBlock(clean, braceIdx)?.body ?? "";
  const name = readStringProp(extBlock, "name") ?? stem;
  const methodsBlock = findNamedObjectBlock(extBlock, "methods");
  const methods = methodsBlock ? extractTopLevelObjectKeys(methodsBlock) : [];

  return {
    filePath: rel,
    absPath,
    name,
    methods,
    isExtension: true,
    ...(registered !== undefined ? { registered } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Filtering, Health Summary & Task Planning Helpers
// ---------------------------------------------------------------------------------------------

export function filterRoutes(
  routes: readonly DenextRouteEntry[],
  query: string,
  kind: DenextRouteKind | "all" = "all",
): DenextRouteEntry[] {
  const needle = query.trim().toLowerCase();
  return routes.filter((r) => {
    if (kind !== "all" && r.kind !== kind) return false;
    if (!needle) return true;
    return r.pattern.toLowerCase().includes(needle) ||
      r.filePath.toLowerCase().includes(needle) ||
      r.kind.toLowerCase().includes(needle) ||
      (r.methods ?? []).some((m) => m.toLowerCase().includes(needle));
  });
}

export function summarizeDenextHealth(input: {
  detected: boolean;
  config: DenextConfigInfo;
  tasks: readonly DenextTaskEntry[];
  routes: readonly DenextRouteEntry[];
  extensions: readonly DenextExtensionEntry[];
}): DenextHealthItem[] {
  const items: DenextHealthItem[] = [];
  if (!input.detected) {
    items.push({
      severity: "error",
      message:
        "No Denext project detected (missing denext.config.ts and denext import in deno.json).",
    });
    return items;
  }

  if (!input.config.configPath) {
    items.push({
      severity: "warn",
      message: "No denext.config.ts found — using defaults from deno.json.",
    });
  }

  const taskNames = new Set(input.tasks.map((t) => t.name));
  if (!taskNames.has("dev") && !taskNames.has("desktop:dev")) {
    items.push({
      severity: "warn",
      message: "No `dev` or `desktop:dev` task defined in deno.json.",
    });
  }
  if (!taskNames.has("build")) {
    items.push({
      severity: "warn",
      message: "No `build` task defined in deno.json.",
    });
  }

  const pageCount = input.routes.filter((r) => r.kind === "page").length;
  if (pageCount === 0) {
    items.push({
      severity: "warn",
      message: "No page routes discovered under app/ or pages/.",
    });
  }

  const unregistered = input.extensions.filter((e) =>
    e.isExtension && e.registered === false
  );
  if (unregistered.length > 0) {
    items.push({
      severity: "warn",
      message: `${unregistered.length} desktop extension${
        unregistered.length === 1 ? "" : "s"
      } not registered in denext.config.ts (${
        unregistered.map((e) => e.name).join(", ")
      }).`,
    });
  }

  const extFileSet = new Set(input.extensions.map((e) => e.filePath));
  const missingRegistered = input.config.registeredExtensions
    .map((p) => toSlashes(p).replace(/^\.\//, ""))
    .filter((p) => p.startsWith("desktop/") && !extFileSet.has(p));
  if (missingRegistered.length > 0) {
    items.push({
      severity: "error",
      message: `Registered extension file missing: ${
        missingRegistered.join(", ")
      }.`,
    });
  }

  if (items.length === 0) {
    items.push({
      severity: "ok",
      message:
        "Denext project structure and desktop configuration look healthy.",
    });
  }
  return items;
}

const SAFE_TASK_NAME_RE = /^[A-Za-z0-9:_-]{1,64}$/;

export function isSafeTaskName(task: string): boolean {
  return SAFE_TASK_NAME_RE.test(task);
}

const BUILTIN_DENO_COMMANDS: Readonly<Record<string, string[]>> = {
  lint: ["lint"],
  fmt: ["fmt", "--check"],
  check: ["check"],
  test: ["test", "-A"],
};

/**
 * Resolve a task name into a safe `deno` argv plan.
 * Prefers tasks explicitly declared in `deno.json`, and also allows safe built-in
 * `deno lint`, `deno fmt --check`, `deno check`, and `deno test -A`.
 */
export function planDenextCommand(
  task: string,
  tasks: readonly DenextTaskEntry[],
): DenextCommandPlan | null {
  const trimmed = task.trim();
  if (!isSafeTaskName(trimmed)) return null;
  if (tasks.some((t) => t.name === trimmed)) {
    return {
      task: trimmed,
      args: ["task", trimmed],
      display: `deno task ${trimmed}`,
    };
  }
  const builtin = BUILTIN_DENO_COMMANDS[trimmed];
  if (builtin) {
    return {
      task: trimmed,
      args: [...builtin],
      display: `deno ${builtin.join(" ")}`,
    };
  }
  return null;
}

/** Pick the best dev task command to launch in a Terminal tile. */
export function preferredDevCommand(tasks: readonly DenextTaskEntry[]): string {
  if (tasks.some((t) => t.name === "dev")) return "deno task dev";
  if (tasks.some((t) => t.name === "desktop:dev")) {
    return "deno task desktop:dev";
  }
  const firstDev = tasks.find((t) => t.category === "dev");
  return firstDev ? `deno task ${firstDev.name}` : "deno task dev";
}

/** Return build & packaging tasks for quick-launch shortcuts. */
export function packagingTasksOf(
  tasks: readonly DenextTaskEntry[],
): DenextTaskEntry[] {
  return tasks.filter((t) =>
    t.category === "build" || t.category === "package"
  );
}
