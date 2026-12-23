/**
 * Default document opener & OS file associations: the pure, client-safe registry of supported
 * document format groups (.txt, .md, source code/config, .html/.htm/.svg, CSV/data/hex), file
 * classification for opening documents inside Qutty tiles, macOS Info.plist CFBundleDocumentTypes
 * generation/merging, and OS query output parsers.
 *
 * The OS-specific query & registration backend lives in `desktop/file-associations.ts` (wired via
 * `desktop/links.ts`), incoming file opens go through `desktop/open-file.ts`, and the Settings UI
 * sits beside "Default browser" in Settings → Links & web (`app/file-associations-settings.tsx`).
 *
 * @module
 */

import type { EditorMode } from "./editor/types.ts";

/** Identifier of a document format group Qutty can register as the OS default opener for. */
export type FileAssociationGroupId =
  | "text"
  | "markdown"
  | "source"
  | "web"
  | "data";

/** Static definition of one supported document format group. */
export interface FileAssociationGroupDef {
  readonly id: FileAssociationGroupId;
  readonly label: string;
  readonly summary: string;
  /** File extensions without leading dot, lowercase. */
  readonly extensions: readonly string[];
  /** macOS Uniform Type Identifiers (first entry is the primary probe UTI). */
  readonly utis: readonly string[];
  /** Freedesktop / MIME types (first entry is the primary probe MIME type). */
  readonly mimeTypes: readonly string[];
  /** Human-readable type name used in macOS Info.plist CFBundleDocumentTypes. */
  readonly plistTypeName: string;
}

/** Per-group live OS association status. */
export interface FileAssociationGroupStatus {
  readonly id: FileAssociationGroupId;
  readonly label: string;
  readonly summary: string;
  readonly extensions: readonly string[];
  /** Whether Qutty is currently the default handler for this group. */
  readonly isDefault: boolean;
  /** Whether Qutty handles some (not all) types in this group. */
  readonly partial: boolean;
  /** Friendly name of the current default handler (e.g. "Qutty", "TextEdit", "VS Code"), or null. */
  readonly currentHandler: string | null;
  /** Raw OS identifier of the current default handler (bundle ID / .desktop / ProgId), or null. */
  readonly currentHandlerId: string | null;
}

/** Overall OS document-association status reported to Settings → Links & web. */
export interface FileAssociationsStatus {
  readonly platform: "darwin" | "linux" | "windows";
  /** Whether the OS lets Qutty register directly (or open OS Settings on Windows). */
  readonly canSet: boolean;
  /** Why registration is unavailable, if `canSet` is false (e.g. unpackaged dev run on macOS). */
  readonly reason?: string;
  /** True when Qutty is the default opener for every supported group. */
  readonly allDefault: boolean;
  /** Per-group status in display order. */
  readonly groups: readonly FileAssociationGroupStatus[];
}

/** Outcome of asking the OS to associate Qutty with one or more document groups. */
export interface SetFileAssociationsResult {
  readonly result:
    | "ok"
    | "partial"
    | "settings-opened"
    | "not-supported"
    | "failed";
  readonly status: FileAssociationsStatus;
  readonly message?: string;
}

/** Qutty's bundle identifier (macOS) and freedesktop desktop ID (Linux). */
export const QUTTY_APP_ID = "org.qutty.Qutty";
export const QUTTY_LINUX_DESKTOP = "org.qutty.Qutty.desktop";
export const QUTTY_WINDOWS_PROGID = "Qutty.Document";

/** Supported document format groups, in display order. */
export const FILE_ASSOCIATION_GROUPS: readonly FileAssociationGroupDef[] = [
  {
    id: "text",
    label: "Plain text & logs",
    summary: ".txt, .log, .cfg, .ini, .conf, .env",
    extensions: ["txt", "log", "cfg", "ini", "conf", "env", "properties"],
    utis: ["public.plain-text", "public.log"],
    mimeTypes: ["text/plain"],
    plistTypeName: "Qutty Plain Text Document",
  },
  {
    id: "markdown",
    label: "Markdown",
    summary: ".md, .markdown, .mdx",
    extensions: ["md", "markdown", "mdx"],
    utis: ["net.daringfireball.markdown", "public.markdown"],
    mimeTypes: ["text/markdown", "text/x-markdown"],
    plistTypeName: "Qutty Markdown Document",
  },
  {
    id: "source",
    label: "Source code & config",
    summary:
      ".ts, .tsx, .js, .json, .yaml, .toml, .rs, .py, .go, .c, .css, .sh, …",
    extensions: [
      "ts",
      "tsx",
      "mts",
      "cts",
      "js",
      "jsx",
      "mjs",
      "cjs",
      "json",
      "jsonc",
      "yaml",
      "yml",
      "toml",
      "rs",
      "py",
      "go",
      "c",
      "h",
      "cpp",
      "hpp",
      "cc",
      "cxx",
      "java",
      "kt",
      "swift",
      "rb",
      "php",
      "sh",
      "bash",
      "zsh",
      "css",
      "scss",
      "less",
      "sql",
      "xml",
      "graphql",
      "vue",
      "svelte",
      "lua",
      "zig",
      "gleam",
    ],
    utis: [
      "public.source-code",
      "public.script",
      "public.json",
      "public.yaml",
      "public.xml",
      "public.shell-script",
      "public.python-script",
      "public.ruby-script",
      "public.c-source",
      "public.c-header",
      "public.c-plus-plus-source",
      "public.swift-source",
      "com.netscape.javascript-source",
    ],
    mimeTypes: [
      "application/json",
      "application/yaml",
      "application/x-yaml",
      "application/toml",
      "text/javascript",
      "application/typescript",
      "text/css",
      "text/x-python",
      "text/x-rust",
      "text/x-c",
      "text/x-c++",
      "text/x-go",
      "text/x-shellscript",
      "application/xml",
      "text/xml",
    ],
    plistTypeName: "Qutty Source Code Document",
  },
  {
    id: "web",
    label: "HTML & web documents",
    summary: ".html, .htm, .xhtml, .svg",
    extensions: ["html", "htm", "xhtml", "svg"],
    utis: ["public.html", "public.xhtml", "public.svg-image"],
    mimeTypes: ["text/html", "application/xhtml+xml", "image/svg+xml"],
    plistTypeName: "Qutty Web Document",
  },
  {
    id: "data",
    label: "CSV, notebooks, data & binary / hex",
    summary: ".csv, .tsv, .ipynb, .bin, .wasm, .dat",
    extensions: ["csv", "tsv", "ipynb", "bin", "wasm", "dat"],
    utis: [
      "public.comma-separated-values-text",
      "public.tab-separated-values-text",
    ],
    mimeTypes: [
      "text/csv",
      "text/tab-separated-values",
      "application/x-ipynb+json",
      "application/wasm",
    ],
    plistTypeName: "Qutty Data & Hex Document",
  },
] as const;

/** All group IDs in order. */
export const ALL_FILE_ASSOCIATION_GROUP_IDS: readonly FileAssociationGroupId[] =
  FILE_ASSOCIATION_GROUPS.map((g) => g.id);

/** Validate a group id string. */
export function isFileAssociationGroupId(
  v: unknown,
): v is FileAssociationGroupId {
  return typeof v === "string" &&
    FILE_ASSOCIATION_GROUPS.some((g) => g.id === v);
}

/** Flat deduplicated list of all Linux MIME types Qutty supports opening. */
export const ALL_ASSOCIATED_MIME_TYPES: readonly string[] = [
  ...new Set(FILE_ASSOCIATION_GROUPS.flatMap((g) => g.mimeTypes)),
];

const BINARY_HEX_EXTS = new Set(["bin", "wasm", "dat"]);
const MARKDOWN_EXTS = new Set(["md", "markdown", "mdx"]);
const HTML_EXTS = new Set(["html", "htm", "xhtml"]);

/** Lowercase extension without leading dot, or `""` when none. */
function fileExtension(path: string): string {
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const base = path.slice(slash + 1).toLowerCase();
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1) : "";
}

/** Parent directory of a POSIX or Windows path (for initializing the Editor's File Explorer). */
export function parentDirectoryOf(path: string): string | undefined {
  const normalized = path.replace(/[\\/]+$/, "");
  const slash = Math.max(
    normalized.lastIndexOf("/"),
    normalized.lastIndexOf("\\"),
  );
  if (slash < 0) return undefined;
  if (slash === 0) return "/";
  // Preserve Windows drive root `C:\`.
  if (slash === 2 && /^[a-zA-Z]:/.test(normalized)) {
    return normalized.slice(0, 3);
  }
  return normalized.slice(0, slash);
}

/** How Qutty opens an incoming local document file. */
export interface ClassifiedOpenedFile {
  readonly groupId: FileAssociationGroupId | null;
  readonly editorMode: EditorMode;
  readonly isHtml: boolean;
}

/** Decide which built-in Editor mode (and group) an opened document belongs to. */
export function classifyOpenedFile(path: string): ClassifiedOpenedFile {
  const ext = fileExtension(path);
  const group = FILE_ASSOCIATION_GROUPS.find((g) => g.extensions.includes(ext));
  const editorMode: EditorMode = MARKDOWN_EXTS.has(ext)
    ? "markdown-preview"
    : BINARY_HEX_EXTS.has(ext)
    ? "hex"
    : "code";
  return {
    groupId: group?.id ?? null,
    editorMode,
    isHtml: HTML_EXTS.has(ext),
  };
}

// ---------------------------------------------------------------------------------------------
// Handler name formatting & OS query parsers
// ---------------------------------------------------------------------------------------------

const KNOWN_HANDLERS: Record<string, string> = {
  "org.qutty.qutty": "Qutty",
  "org.qutty.qutty.desktop": "Qutty",
  "qutty.desktop": "Qutty",
  "qutty.document": "Qutty",
  "com.apple.textedit": "TextEdit",
  "com.apple.safari": "Safari",
  "com.apple.dt.xcode": "Xcode",
  "com.microsoft.vscode": "VS Code",
  "com.microsoft.vscodeinsiders": "VS Code Insiders",
  "com.vscodium": "VSCodium",
  "com.sublimetext.4": "Sublime Text",
  "com.sublimetext.3": "Sublime Text",
  "dev.zed.zed": "Zed",
  "com.google.chrome": "Chrome",
  "com.brave.browser": "Brave",
  "org.mozilla.firefox": "Firefox",
  "company.thebrowser.browser": "Arc",
  "com.microsoft.edgemac": "Edge",
  "msegedgehtm": "Edge",
  "msedgehtm": "Edge",
  "chromehtml": "Chrome",
  "firefoxurl": "Firefox",
  "txtfile": "Notepad",
  "txtfilelegacy": "Notepad",
  "vscode.ts": "VS Code",
  "vscode.js": "VS Code",
  "vscode.md": "VS Code",
  "org.gnome.texteditor.desktop": "GNOME Text Editor",
  "org.gnome.gedit.desktop": "gedit",
  "org.kde.kate.desktop": "Kate",
  "org.kde.kwrite.desktop": "KWrite",
  "code.desktop": "VS Code",
  "firefox.desktop": "Firefox",
  "google-chrome.desktop": "Chrome",
  "chromium.desktop": "Chromium",
};

/** Whether a raw OS handler identifier (macOS bundle ID, Linux .desktop, Windows ProgId) is Qutty. */
export function isQuttyHandlerId(id: string | null | undefined): boolean {
  if (!id) return false;
  const low = id.trim().toLowerCase();
  return low === QUTTY_APP_ID.toLowerCase() ||
    low === QUTTY_LINUX_DESKTOP.toLowerCase() ||
    low === "qutty.desktop" ||
    low === QUTTY_WINDOWS_PROGID.toLowerCase() ||
    low.startsWith("qutty.");
}

/** Turn a raw OS handler ID into a concise human-readable app label. */
export function formatHandlerName(
  id: string | null | undefined,
): string | null {
  if (!id) return null;
  const trimmed = id.trim();
  if (!trimmed) return null;
  const known = KNOWN_HANDLERS[trimmed.toLowerCase()];
  if (known) return known;
  // Linux .desktop entry: strip `.desktop` and reverse-DNS prefix.
  if (trimmed.endsWith(".desktop")) {
    const stem = trimmed.slice(0, -".desktop".length);
    const last = stem.split(".").at(-1) ?? stem;
    return last ? last[0].toUpperCase() + last.slice(1) : trimmed;
  }
  // macOS reverse-DNS bundle ID: take final segment.
  if (trimmed.includes(".")) {
    const last = trimmed.split(".").at(-1) ?? trimmed;
    if (last && last.length <= 32) return last;
  }
  return trimmed;
}

/** Parse `xdg-mime query default <mime>` stdout. */
export function parseXdgMimeDefault(output: string): string | null {
  const line = output.split(/\r?\n/).map((l) => l.trim()).find((l) =>
    l.length > 0 && l.endsWith(".desktop")
  );
  return line ?? null;
}

/** Parse a `reg.exe query` value line (e.g. `ProgId    REG_SZ    Qutty.Document`). */
export function parseRegQueryValue(
  output: string,
  valueName: string,
): string | null {
  const target = valueName.toLowerCase();
  for (const raw of output.split(/\r?\n/)) {
    const m = /^\s*(\S+)\s+REG_\w+\s+(.*)$/.exec(raw);
    if (!m) continue;
    if (m[1].toLowerCase() === target) {
      const val = m[2].trim();
      return val || null;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// UI copy helpers
// ---------------------------------------------------------------------------------------------

/** Top-level summary sentence for Settings → Links & web → Default document opener. */
export function fileAssociationsSummary(
  status: FileAssociationsStatus,
): string {
  if (status.allDefault) {
    return "Qutty is the default document opener for all supported file formats.";
  }
  const n = status.groups.filter((g) => g.isDefault).length;
  if (n === 0) {
    return "Choose which document formats open directly in Qutty's built-in editor and browser.";
  }
  return `Qutty is the default opener for ${n} of ${status.groups.length} document format groups.`;
}

/** Outcome sentence shown after clicking an associate button. */
export function setAssociationsOutcomeText(
  res: SetFileAssociationsResult,
): string {
  if (res.message) return res.message;
  switch (res.result) {
    case "ok":
      return "Updated default document associations.";
    case "partial":
      return "Some formats were associated with Qutty; others were kept by the system.";
    case "settings-opened":
      return "Registered Qutty with Windows. Pick Qutty in Settings → Default apps, then return to Qutty.";
    case "not-supported":
      return res.status.reason ??
        "Install the packaged Qutty app to register as the default document opener.";
    case "failed":
      return "The system could not update document associations.";
  }
}

// ---------------------------------------------------------------------------------------------
// macOS Info.plist CFBundleDocumentTypes XML builder & merger (used by scripts/package-macos.ts)
// ---------------------------------------------------------------------------------------------

function xmlEscape(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Render one `<dict>` entry for `CFBundleDocumentTypes` in macOS Info.plist. */
function renderMacosDocumentTypeDict(
  group: FileAssociationGroupDef,
): string {
  const exts = group.extensions
    .map((ext) => `\t\t\t\t<string>${xmlEscape(ext)}</string>`)
    .join("\n");
  const utis = group.utis
    .map((uti) => `\t\t\t\t<string>${xmlEscape(uti)}</string>`)
    .join("\n");
  return [
    "\t\t<dict>",
    "\t\t\t<key>CFBundleTypeName</key>",
    `\t\t\t<string>${xmlEscape(group.plistTypeName)}</string>`,
    "\t\t\t<key>CFBundleTypeRole</key>",
    "\t\t\t<string>Editor</string>",
    "\t\t\t<key>LSHandlerRank</key>",
    "\t\t\t<string>Alternate</string>",
    "\t\t\t<key>CFBundleTypeExtensions</key>",
    "\t\t\t<array>",
    exts,
    "\t\t\t</array>",
    "\t\t\t<key>LSItemContentTypes</key>",
    "\t\t\t<array>",
    utis,
    "\t\t\t</array>",
    "\t\t</dict>",
  ].join("\n");
}

/** Find the index range of the `<array>...</array>` body following `openEnd`, handling nested arrays. */
function findMatchingArrayClose(xml: string, openEnd: number): number {
  const tagRe = /<(\/?)array\b[^>]*>/g;
  tagRe.lastIndex = openEnd;
  let depth = 1;
  for (let m = tagRe.exec(xml); m; m = tagRe.exec(xml)) {
    depth += m[1] === "/" ? -1 : 1;
    if (depth === 0) return m.index;
  }
  return -1;
}

/**
 * Merge Qutty's supported document types into a macOS `Info.plist` XML string.
 * Preserves any existing `CFBundleDocumentTypes` entries from Denext (e.g. webBrowser HTML)
 * while idempotently replacing/appending Qutty's own `Qutty * Document` entries.
 */
export function mergeMacosDocumentTypesPlist(plistXml: string): string {
  const quttyNames = new Set(
    FILE_ASSOCIATION_GROUPS.map((g) => xmlEscape(g.plistTypeName)),
  );
  const newEntries = FILE_ASSOCIATION_GROUPS
    .map(renderMacosDocumentTypeDict)
    .join("\n");

  const openRe = /<key>CFBundleDocumentTypes<\/key>\s*<array>/;
  const openMatch = openRe.exec(plistXml);
  if (openMatch) {
    const bodyStart = openMatch.index + openMatch[0].length;
    const bodyEnd = findMatchingArrayClose(plistXml, bodyStart);
    if (bodyEnd < 0) {
      throw new Error("Info.plist has unclosed CFBundleDocumentTypes <array>");
    }
    // Strip any prior Qutty document type dicts to keep merging idempotent.
    const existingBody = plistXml.slice(bodyStart, bodyEnd).replace(
      /\s*<dict>[\s\S]*?<\/dict>/g,
      (dictBlock) => {
        const nameMatch =
          /<key>CFBundleTypeName<\/key>\s*<string>([^<]*)<\/string>/.exec(
            dictBlock,
          );
        return nameMatch && quttyNames.has(nameMatch[1]) ? "" : dictBlock;
      },
    ).trimEnd();
    const combined = existingBody
      ? `${existingBody}\n${newEntries}\n\t`
      : `\n${newEntries}\n\t`;
    return plistXml.slice(0, bodyStart) + combined + plistXml.slice(bodyEnd);
  }

  // No CFBundleDocumentTypes key yet: insert before the root closing `</dict>`.
  const closeIdx = plistXml.lastIndexOf("</dict>");
  if (closeIdx < 0) {
    throw new Error("Info.plist is missing a closing </dict>");
  }
  const section = [
    "\t<key>CFBundleDocumentTypes</key>",
    "\t<array>",
    newEntries,
    "\t</array>\n",
  ].join("\n");
  return plistXml.slice(0, closeIdx) + section + plistXml.slice(closeIdx);
}

/**
 * Normalize a raw OS-opened document path or `file://` URL, stripping optional `#L12` /
 * `#L12-L34` line fragments and decoding percent-encoding on `file://` URLs.
 */
export function parseOpenedFileTarget(
  raw: string,
): { path: string; line?: number } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let path = trimmed;
  let line: number | undefined;
  if (/^file:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      if (u.protocol !== "file:") return null;
      const hashLine = /^#L?(\d+)(?:-L?\d+)?$/i.exec(u.hash);
      if (hashLine) {
        const parsed = Number.parseInt(hashLine[1], 10);
        if (parsed > 0) line = parsed;
      }
      const decoded = decodeURIComponent(u.pathname);
      path = /^\/[a-zA-Z]:/.test(decoded) ? decoded.slice(1) : decoded;
    } catch {
      return null;
    }
  } else {
    const hashIdx = path.lastIndexOf("#");
    if (hashIdx > 0) {
      const hashLine = /^#L?(\d+)(?:-L?\d+)?$/i.exec(path.slice(hashIdx));
      if (hashLine) {
        const parsed = Number.parseInt(hashLine[1], 10);
        if (parsed > 0) line = parsed;
        path = path.slice(0, hashIdx);
      }
    }
  }
  const clean = path.trim();
  if (!clean) return null;
  return line !== undefined ? { path: clean, line } : { path: clean };
}

// ---------------------------------------------------------------------------------------------
// Demo / in-browser stand-in (for E2E tests and browser preview)
// ---------------------------------------------------------------------------------------------

/** Stateful in-memory file-association backend for browser demo & E2E tests. */
export function createDemoFileAssociations(
  platform: "darwin" | "linux" | "windows" = "darwin",
): {
  status(): Promise<FileAssociationsStatus>;
  set(
    groups: readonly FileAssociationGroupId[],
  ): Promise<SetFileAssociationsResult>;
} {
  const associated = new Set<FileAssociationGroupId>();
  const defaultOthers: Record<FileAssociationGroupId, string> = {
    text: "com.apple.TextEdit",
    markdown: "com.microsoft.VSCode",
    source: "com.microsoft.VSCode",
    web: "com.apple.Safari",
    data: "com.apple.TextEdit",
  };
  const buildStatus = (): FileAssociationsStatus => {
    const groups: FileAssociationGroupStatus[] = FILE_ASSOCIATION_GROUPS.map(
      (g) => {
        const isDef = associated.has(g.id);
        const raw = isDef ? QUTTY_APP_ID : defaultOthers[g.id];
        return {
          id: g.id,
          label: g.label,
          summary: g.summary,
          extensions: g.extensions,
          isDefault: isDef,
          partial: false,
          currentHandler: formatHandlerName(raw),
          currentHandlerId: raw,
        };
      },
    );
    return {
      platform,
      canSet: true,
      allDefault: groups.every((g) => g.isDefault),
      groups,
    };
  };
  return {
    status: () => Promise.resolve(buildStatus()),
    set: (groups) => {
      for (const id of groups) {
        if (isFileAssociationGroupId(id)) associated.add(id);
      }
      return Promise.resolve({
        result: "ok",
        status: buildStatus(),
      });
    },
  };
}
