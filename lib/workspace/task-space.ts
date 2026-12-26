/**
 * Worktree-Backed Task Spaces + repo-level `qutty.yaml` configuration:
 *
 * - Strict, zero-dependency `qutty.yaml` subset parser & validator (no eval).
 * - Security path validator (`validateRelativeRepoPath`, `isPathWithinRoot`) blocking
 *   path traversal, absolute paths, NUL bytes, `.git` internals, and symlink escapes.
 * - Deterministic port-offset allocator (`allocateTaskSpacePortOffset`) so parallel
 *   worktrees never collide on local dev ports (`QUTTY_PORT_OFFSET`, `QUTTY_WORKTREE_ID`, `PORT`).
 * - SHA-256 trust hash (`computeRepoConfigTrustHash`) over `setup` + `devCommand` so users
 *   explicitly approve repo commands and are re-prompted whenever `qutty.yaml` changes.
 * - Discriminated-union lifecycle (`TaskSpaceLifecycle`) and shared IPC request/result types.
 *
 * Pure and client-safe.
 *
 * @module
 */

const TRUSTED_REPO_HASHES_KEY = "qutty.taskspace.trusted.v1";

export const DEFAULT_PORT_BASE = 3000;
export const DEFAULT_PORT_STRIDE = 10;

export type TaskSpaceTileKind = "coding" | "terminal" | "scm" | "web";

const VALID_TILE_KINDS = new Set<string>(["coding", "terminal", "scm", "web"]);

export const DEFAULT_TASK_SPACE_TILES: readonly TaskSpaceTileKind[] = [
  "coding",
  "terminal",
  "scm",
];

/** Parsed and validated repo-level `qutty.yaml` configuration. */
export interface QuttyRepoConfig {
  sharedSymlinks: string[];
  sharedCopies: string[];
  setup: string[];
  devCommand?: string;
  previewUrl?: string;
  portBase: number;
  portStride: number;
  sharedComposeServices: string[];
  defaultTiles: TaskSpaceTileKind[];
}

export const DEFAULT_QUTTY_REPO_CONFIG: QuttyRepoConfig = {
  sharedSymlinks: [],
  sharedCopies: [],
  setup: [],
  portBase: DEFAULT_PORT_BASE,
  portStride: DEFAULT_PORT_STRIDE,
  sharedComposeServices: [],
  defaultTiles: [...DEFAULT_TASK_SPACE_TILES],
};

export interface QuttyYamlParseResult {
  ok: boolean;
  config: QuttyRepoConfig;
  errors: string[];
  warnings: string[];
}

export type RelativePathValidation =
  | { ok: true; path: string }
  | { ok: false; reason: string };

/** Persisted metadata extending a `WorkspaceSpace` backed by a linked git worktree. */
export interface TaskSpaceMeta {
  worktreePath: string;
  repoRoot: string;
  branch: string;
  portOffset: number;
  worktreeId: string;
  previewUrl?: string;
}

/** Discriminated-union lifecycle for Task Space provisioning & teardown UI flows. */
export type TaskSpaceLifecycle =
  | { status: "idle" }
  | {
    status: "provisioning";
    repoRoot: string;
    branch: string;
    step?: string;
  }
  | { status: "ready"; meta: TaskSpaceMeta }
  | { status: "tearing-down"; worktreePath: string; force?: boolean }
  | { status: "error"; message: string; recoverable?: boolean };

export interface TaskSpacePortAllocation {
  slot: number;
  portOffset: number;
  port: number;
  worktreeId: string;
}

export interface TaskSpaceEnv {
  QUTTY_PORT_OFFSET: string;
  QUTTY_WORKTREE_ID: string;
  PORT: string;
}

export interface TaskSpaceRepoInspection {
  exists: boolean;
  repoRoot: string;
  config: QuttyRepoConfig;
  errors: string[];
  warnings: string[];
  trustHash: string;
  hasCommands: boolean;
  needsApproval: boolean;
}

export interface ProvisionTaskSpaceRequest {
  repoRoot: string;
  branch: string;
  createBranch?: boolean;
  worktreePath?: string;
  worktreeFolder?: string;
  portOffset: number;
  worktreeId: string;
  approveCommands?: boolean;
  expectedTrustHash?: string;
}

export interface ProvisionTaskSpaceResult {
  ok: boolean;
  error?: string;
  repoRoot?: string;
  worktreePath?: string;
  branch?: string;
  worktreeId?: string;
  portOffset?: number;
  env?: TaskSpaceEnv;
  previewUrl?: string;
  setupCommands?: string[];
  devCommand?: string;
  commandsApproved?: boolean;
  trustHash?: string;
  symlinkedPaths?: string[];
  copiedPaths?: string[];
  sharedComposeServices?: string[];
  defaultTiles?: TaskSpaceTileKind[];
  warnings?: string[];
}

export interface TeardownTaskSpaceRequest {
  repoRoot: string;
  worktreePath: string;
  branch?: string;
  force?: boolean;
  deleteBranch?: boolean;
}

export interface TeardownTaskSpaceResult {
  ok: boolean;
  dirty?: boolean;
  dirtyFiles?: string[];
  worktreeRemoved?: boolean;
  branchDeleted?: boolean;
  branchWarning?: string;
  error?: string;
}

// ---------------------------------------------------------------------------------------------
// Security Path Validation
// ---------------------------------------------------------------------------------------------

/**
 * Validate a repo-relative path from `qutty.yaml` (`sharedSymlinks` / `sharedCopies`).
 * Rejects `..`, `.`, absolute paths, drive letters, UNC paths, NUL/control characters,
 * and `.git` internals.
 */
export function validateRelativeRepoPath(
  rawPath: string,
): RelativePathValidation {
  if (typeof rawPath !== "string") {
    return { ok: false, reason: "path must be a string" };
  }
  if (rawPath.includes("\0")) {
    return { ok: false, reason: "path must not contain NUL bytes" };
  }
  if (/[\r\n]/.test(rawPath)) {
    return { ok: false, reason: "path must not contain line breaks" };
  }
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return { ok: false, reason: "path must not be empty" };
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("\\")) {
    return { ok: false, reason: "absolute paths are not allowed" };
  }
  if (/^[A-Za-z]:/.test(trimmed)) {
    return { ok: false, reason: "drive-qualified paths are not allowed" };
  }

  let slashPath = trimmed.replace(/\\/g, "/");
  if (slashPath.startsWith("./")) {
    slashPath = slashPath.slice(2);
  }
  slashPath = slashPath.replace(/\/+$/, "");
  if (!slashPath) {
    return { ok: false, reason: "path must refer to an entry inside the repo" };
  }

  const rawSegments = slashPath.split("/");
  const cleanSegments: string[] = [];
  for (const seg of rawSegments) {
    if (seg === "") {
      continue;
    }
    if (seg === "..") {
      return { ok: false, reason: "path traversal ('..') is not allowed" };
    }
    if (seg === ".") {
      return {
        ok: false,
        reason: "relative dot segments ('.') are not allowed",
      };
    }
    cleanSegments.push(seg);
  }
  if (cleanSegments.length === 0) {
    return { ok: false, reason: "path must refer to an entry inside the repo" };
  }
  if (cleanSegments[0] === ".git") {
    return { ok: false, reason: "access to '.git' internals is not allowed" };
  }
  const normalized = cleanSegments.join("/");
  if (normalized.length > 1024) {
    return { ok: false, reason: "path is too long" };
  }
  return { ok: true, path: normalized };
}

/**
 * Verify that `canonicalTarget` (resolved via `realPath`) resides strictly within `canonicalRoot`
 * (preventing symlink escapes outside the repository root, and sibling prefix collisions like
 * `/repo-evil` vs `/repo`).
 */
export function isPathWithinRoot(
  canonicalRoot: string,
  canonicalTarget: string,
): boolean {
  const norm = (p: string) => {
    const slashed = p.replace(/\\/g, "/").replace(/(?<!^[A-Za-z]:)\/+$/, "");
    return /^[A-Za-z]:/.test(slashed) ? slashed.toLowerCase() : slashed;
  };
  const root = norm(canonicalRoot);
  const target = norm(canonicalTarget);
  if (!root || !target || target === root) return false;
  const prefix = root.endsWith("/") ? root : `${root}/`;
  return target.startsWith(prefix);
}

// ---------------------------------------------------------------------------------------------
// Strict YAML Subset Parser (`qutty.yaml`)
// ---------------------------------------------------------------------------------------------

type YamlValue = string | string[] | Record<string, string>;

const MAX_YAML_BYTES = 128 * 1024;
const MAX_LIST_ITEMS = 64;

/** Strip an unquoted inline `# ...` comment (must be preceded by whitespace or start of string). */
function stripInlineComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === '"') {
      if (ch === "\\" && i + 1 < line.length) {
        i++;
        continue;
      }
      if (ch === '"') quote = null;
    } else if (quote === "'") {
      if (ch === "'" && line[i + 1] === "'") {
        i++;
        continue;
      }
      if (ch === "'") quote = null;
    } else {
      if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
        return line.slice(0, i).trimEnd();
      }
    }
  }
  return line.trimEnd();
}

function parseScalar(
  raw: string,
  lineNo: number,
  errors: string[],
): string | null {
  const s = raw.trim();
  if (!s) return "";
  if (s.startsWith('"')) {
    if (s.length < 2 || !s.endsWith('"')) {
      errors.push(`Line ${lineNo}: unterminated double-quoted string`);
      return null;
    }
    let out = "";
    for (let i = 1; i < s.length - 1; i++) {
      const ch = s[i];
      if (ch === "\\") {
        if (i + 1 >= s.length - 1) {
          errors.push(
            `Line ${lineNo}: trailing escape in double-quoted string`,
          );
          return null;
        }
        const next = s[++i];
        if (next === "n") out += "\n";
        else if (next === "t") out += "\t";
        else if (next === "r") out += "\r";
        else if (next === '"' || next === "\\" || next === "/") out += next;
        else out += next;
      } else if (ch === '"') {
        errors.push(
          `Line ${lineNo}: unexpected quote inside double-quoted string`,
        );
        return null;
      } else {
        out += ch;
      }
    }
    return out;
  }
  if (s.startsWith("'")) {
    if (s.length < 2 || !s.endsWith("'")) {
      errors.push(`Line ${lineNo}: unterminated single-quoted string`);
      return null;
    }
    let out = "";
    for (let i = 1; i < s.length - 1; i++) {
      if (s[i] === "'") {
        if (s[i + 1] === "'") {
          out += "'";
          i++;
        } else {
          errors.push(
            `Line ${lineNo}: unexpected quote inside single-quoted string`,
          );
          return null;
        }
      } else {
        out += s[i];
      }
    }
    return out;
  }
  return s;
}

function parseFlowArray(
  raw: string,
  lineNo: number,
  errors: string[],
): string[] | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
    errors.push(`Line ${lineNo}: malformed inline list`);
    return null;
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  const items: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote === '"') {
      cur += ch;
      if (ch === "\\" && i + 1 < inner.length) {
        cur += inner[++i];
      } else if (ch === '"') {
        quote = null;
      }
    } else if (quote === "'") {
      cur += ch;
      if (ch === "'" && inner[i + 1] === "'") {
        cur += inner[++i];
      } else if (ch === "'") {
        quote = null;
      }
    } else {
      if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
      } else if (ch === ",") {
        const parsed = parseScalar(cur, lineNo, errors);
        if (parsed === null) return null;
        if (parsed !== "") items.push(parsed);
        cur = "";
      } else {
        cur += ch;
      }
    }
  }
  if (quote !== null) {
    errors.push(`Line ${lineNo}: unterminated quoted item in inline list`);
    return null;
  }
  if (cur.trim() !== "") {
    const parsed = parseScalar(cur, lineNo, errors);
    if (parsed === null) return null;
    if (parsed !== "") items.push(parsed);
  }
  return items;
}

function parseFlowMap(
  raw: string,
  lineNo: number,
  errors: string[],
): Record<string, string> | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    errors.push(`Line ${lineNo}: malformed inline map`);
    return null;
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return {};
  const map: Record<string, string> = {};
  const parts: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote === '"') {
      cur += ch;
      if (ch === "\\" && i + 1 < inner.length) cur += inner[++i];
      else if (ch === '"') quote = null;
    } else if (quote === "'") {
      cur += ch;
      if (ch === "'" && inner[i + 1] === "'") cur += inner[++i];
      else if (ch === "'") quote = null;
    } else {
      if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
      } else if (ch === ",") {
        parts.push(cur);
        cur = "";
      } else {
        cur += ch;
      }
    }
  }
  if (quote !== null) {
    errors.push(`Line ${lineNo}: unterminated quote in inline map`);
    return null;
  }
  if (cur.trim()) parts.push(cur);
  for (const part of parts) {
    const colon = part.indexOf(":");
    if (colon <= 0) {
      errors.push(`Line ${lineNo}: expected 'key: value' inside inline map`);
      return null;
    }
    const k = part.slice(0, colon).trim();
    const v = parseScalar(part.slice(colon + 1), lineNo, errors);
    if (!k || v === null) return null;
    map[k] = v;
  }
  return map;
}

function parseYamlSubset(
  text: string,
  errors: string[],
): Record<string, YamlValue> {
  const doc: Record<string, YamlValue> = {};
  const cleanText = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (cleanText.length > MAX_YAML_BYTES) {
    errors.push(`qutty.yaml exceeds ${MAX_YAML_BYTES} bytes`);
    return doc;
  }

  const lines = cleanText.split(/\r?\n/);
  let currentKey: string | null = null;
  let blockKind: "unknown" | "array" | "map" = "unknown";

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNo = idx + 1;
    const rawLine = lines[idx];
    if (/^\s*$/.test(rawLine) || /^\s*#/.test(rawLine)) continue;
    if (/^ *\t/.test(rawLine)) {
      errors.push(`Line ${lineNo}: tabs are not allowed for YAML indentation`);
      continue;
    }
    const stripped = stripInlineComment(rawLine);
    if (!stripped.trim()) continue;
    // Allow document markers `---` / `...`
    if (stripped === "---" || stripped === "...") continue;

    const indent = stripped.length - stripped.trimStart().length;
    const content = stripped.trimStart();

    if (indent === 0) {
      if (content.startsWith("- ") || content === "-") {
        errors.push(`Line ${lineNo}: top-level list item without a parent key`);
        currentKey = null;
        blockKind = "unknown";
        continue;
      }
      const match = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:(.*)$/.exec(content);
      if (!match) {
        errors.push(`Line ${lineNo}: expected 'key: value' entry`);
        currentKey = null;
        blockKind = "unknown";
        continue;
      }
      const key = match[1];
      const rest = match[2].trim();
      if (rest === "") {
        currentKey = key;
        blockKind = "unknown";
        doc[key] = [];
      } else if (rest.startsWith("[")) {
        const arr = parseFlowArray(rest, lineNo, errors);
        if (arr !== null) doc[key] = arr;
        currentKey = null;
        blockKind = "unknown";
      } else if (rest.startsWith("{")) {
        const map = parseFlowMap(rest, lineNo, errors);
        if (map !== null) doc[key] = map;
        currentKey = null;
        blockKind = "unknown";
      } else {
        const scalar = parseScalar(rest, lineNo, errors);
        if (scalar !== null) doc[key] = scalar;
        currentKey = null;
        blockKind = "unknown";
      }
    } else {
      if (!currentKey) {
        errors.push(
          `Line ${lineNo}: unexpected indentation without parent key`,
        );
        continue;
      }
      if (content.startsWith("- ") || content === "-") {
        if (blockKind === "map") {
          errors.push(`Line ${lineNo}: cannot mix map entries and list items`);
          continue;
        }
        blockKind = "array";
        const itemRaw = content === "-" ? "" : content.slice(2);
        const item = parseScalar(itemRaw, lineNo, errors);
        if (item !== null && item !== "") {
          const arr = Array.isArray(doc[currentKey])
            ? (doc[currentKey] as string[])
            : [];
          if (arr.length < MAX_LIST_ITEMS) arr.push(item);
          doc[currentKey] = arr;
        }
      } else {
        const subMatch = /^([A-Za-z_][A-Za-z0-9_.-]*)\s*:(.*)$/.exec(content);
        if (!subMatch) {
          errors.push(`Line ${lineNo}: malformed indented entry`);
          continue;
        }
        if (blockKind === "array") {
          errors.push(`Line ${lineNo}: cannot mix list items and map entries`);
          continue;
        }
        blockKind = "map";
        const map = !Array.isArray(doc[currentKey]) &&
            typeof doc[currentKey] === "object" && doc[currentKey] !== null
          ? (doc[currentKey] as Record<string, string>)
          : {};
        const subVal = parseScalar(subMatch[2], lineNo, errors);
        if (subVal !== null) {
          map[subMatch[1]] = subVal;
        }
        doc[currentKey] = map;
      }
    }
  }

  return doc;
}

const KEY_ALIASES: Record<string, keyof QuttyRepoConfig> = {
  sharedSymlinks: "sharedSymlinks",
  shared_symlinks: "sharedSymlinks",
  sharedCopies: "sharedCopies",
  shared_copies: "sharedCopies",
  setup: "setup",
  devCommand: "devCommand",
  dev_command: "devCommand",
  previewUrl: "previewUrl",
  preview_url: "previewUrl",
  portBase: "portBase",
  port_base: "portBase",
  portStride: "portStride",
  port_stride: "portStride",
  sharedComposeServices: "sharedComposeServices",
  shared_compose_services: "sharedComposeServices",
  defaultTiles: "defaultTiles",
  default_tiles: "defaultTiles",
};

function asStringArray(
  val: YamlValue,
  field: string,
  errors: string[],
  allowSingleScalar = false,
): string[] {
  if (Array.isArray(val)) return val.map((x) => x.trim()).filter(Boolean);
  if (allowSingleScalar && typeof val === "string") {
    const t = val.trim();
    return t ? [t] : [];
  }
  errors.push(`Field '${field}' must be a list of strings`);
  return [];
}

/**
 * Parse and validate a repository's `qutty.yaml` text into a safe `QuttyRepoConfig`.
 */
export function parseQuttyYaml(text: string): QuttyYamlParseResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const rawDoc = parseYamlSubset(text, errors);

  const config: QuttyRepoConfig = {
    sharedSymlinks: [],
    sharedCopies: [],
    setup: [],
    portBase: DEFAULT_PORT_BASE,
    portStride: DEFAULT_PORT_STRIDE,
    sharedComposeServices: [],
    defaultTiles: [...DEFAULT_TASK_SPACE_TILES],
  };

  let explicitTiles = false;

  for (const [rawKey, rawVal] of Object.entries(rawDoc)) {
    const canonical = KEY_ALIASES[rawKey];
    if (!canonical) {
      warnings.push(`Unknown key '${rawKey}' ignored`);
      continue;
    }

    switch (canonical) {
      case "sharedSymlinks": {
        const items = asStringArray(rawVal, rawKey, errors);
        for (const item of items) {
          const check = validateRelativeRepoPath(item);
          if (!check.ok) {
            errors.push(
              `Invalid sharedSymlinks path '${item}': ${check.reason}`,
            );
          } else if (!config.sharedSymlinks.includes(check.path)) {
            config.sharedSymlinks.push(check.path);
          }
        }
        break;
      }
      case "sharedCopies": {
        const items = asStringArray(rawVal, rawKey, errors);
        for (const item of items) {
          const check = validateRelativeRepoPath(item);
          if (!check.ok) {
            errors.push(`Invalid sharedCopies path '${item}': ${check.reason}`);
          } else if (!config.sharedCopies.includes(check.path)) {
            config.sharedCopies.push(check.path);
          }
        }
        break;
      }
      case "setup": {
        const items = asStringArray(rawVal, rawKey, errors, true);
        for (const cmd of items) {
          if (cmd.includes("\0")) {
            errors.push("setup command must not contain NUL bytes");
          } else {
            config.setup.push(cmd.slice(0, 1024));
          }
        }
        break;
      }
      case "devCommand": {
        if (typeof rawVal !== "string") {
          errors.push(`Field '${rawKey}' must be a string`);
        } else {
          const trimmed = rawVal.trim();
          if (trimmed.includes("\0")) {
            errors.push("devCommand must not contain NUL bytes");
          } else if (trimmed) {
            config.devCommand = trimmed.slice(0, 1024);
          }
        }
        break;
      }
      case "previewUrl": {
        if (typeof rawVal !== "string") {
          errors.push(`Field '${rawKey}' must be a string`);
        } else {
          const trimmed = rawVal.trim();
          if (trimmed && !/^https?:\/\//i.test(trimmed)) {
            errors.push(
              `Field '${rawKey}' must start with http:// or https://`,
            );
          } else if (trimmed) {
            config.previewUrl = trimmed.slice(0, 1024);
          }
        }
        break;
      }
      case "portBase": {
        if (typeof rawVal !== "string" || !/^\d+$/.test(rawVal.trim())) {
          errors.push(`Field '${rawKey}' must be an integer in 1..65535`);
        } else {
          const n = Number(rawVal.trim());
          if (!Number.isInteger(n) || n < 1 || n > 65535) {
            errors.push(`Field '${rawKey}' must be an integer in 1..65535`);
          } else {
            config.portBase = n;
          }
        }
        break;
      }
      case "portStride": {
        if (typeof rawVal !== "string" || !/^\d+$/.test(rawVal.trim())) {
          errors.push(`Field '${rawKey}' must be an integer in 1..10000`);
        } else {
          const n = Number(rawVal.trim());
          if (!Number.isInteger(n) || n < 1 || n > 10000) {
            errors.push(`Field '${rawKey}' must be an integer in 1..10000`);
          } else {
            config.portStride = n;
          }
        }
        break;
      }
      case "sharedComposeServices": {
        const items = asStringArray(rawVal, rawKey, errors);
        for (const svc of items) {
          if (!/^[A-Za-z0-9._-]+$/.test(svc)) {
            errors.push(`Invalid compose service name '${svc}'`);
          } else if (!config.sharedComposeServices.includes(svc)) {
            config.sharedComposeServices.push(svc);
          }
        }
        break;
      }
      case "defaultTiles": {
        const items = asStringArray(rawVal, rawKey, errors);
        const valid: TaskSpaceTileKind[] = [];
        for (const item of items) {
          const lower = item.toLowerCase();
          if (!VALID_TILE_KINDS.has(lower)) {
            errors.push(
              `Invalid defaultTiles entry '${item}' (expected coding, terminal, scm, or web)`,
            );
          } else if (!valid.includes(lower as TaskSpaceTileKind)) {
            valid.push(lower as TaskSpaceTileKind);
          }
        }
        if (valid.length > 0) {
          config.defaultTiles = valid;
          explicitTiles = true;
        }
        break;
      }
    }
  }

  if (!explicitTiles && config.previewUrl) {
    config.defaultTiles = ["coding", "terminal", "scm", "web"];
  }

  return {
    ok: errors.length === 0,
    config,
    errors,
    warnings,
  };
}

// ---------------------------------------------------------------------------------------------
// Deterministic Port Offset Allocation & Template Substitution
// ---------------------------------------------------------------------------------------------

function slugForWorktreeId(branch?: string): string {
  if (!branch) return "wt";
  const slug = branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  return slug || "wt";
}

/**
 * Deterministically assign the lowest unused slot (`0, 1, 2, ...`) so parallel Task Spaces
 * never collide on local dev ports. Freed slots are automatically reused after teardown.
 */
export function allocateTaskSpacePortOffset(
  existingSpaces: readonly { portOffset?: number }[],
  opts: {
    portBase?: number;
    portStride?: number;
    branch?: string;
  } = {},
): TaskSpacePortAllocation {
  const portBase = opts.portBase ?? DEFAULT_PORT_BASE;
  const portStride = Math.max(1, opts.portStride ?? DEFAULT_PORT_STRIDE);
  const usedOffsets = new Set<number>();
  for (const sp of existingSpaces) {
    if (
      typeof sp.portOffset === "number" &&
      Number.isInteger(sp.portOffset) &&
      sp.portOffset >= 0
    ) {
      usedOffsets.add(sp.portOffset);
    }
  }

  let slot = 0;
  while (usedOffsets.has(slot * portStride)) {
    slot++;
  }
  const portOffset = slot * portStride;
  const port = portBase + portOffset;
  const worktreeId = `${slugForWorktreeId(opts.branch)}-${slot}`;
  return { slot, portOffset, port, worktreeId };
}

/** Build the deterministic Task Space environment variables injected into its terminal tiles. */
export function buildTaskSpaceEnv(opts: {
  portOffset: number;
  portBase?: number;
  worktreeId: string;
}): TaskSpaceEnv {
  const portBase = opts.portBase ?? DEFAULT_PORT_BASE;
  return {
    QUTTY_PORT_OFFSET: String(opts.portOffset),
    QUTTY_WORKTREE_ID: opts.worktreeId,
    PORT: String(portBase + opts.portOffset),
  };
}

/**
 * Substitute `${port}`, `${PORT}`, `${QUTTY_PORT_OFFSET}`, and `${QUTTY_WORKTREE_ID}` in a
 * `previewUrl` template.
 */
export function interpolatePreviewUrl(
  template: string,
  vars: { port: number; portOffset: number; worktreeId?: string },
): string {
  return template.replace(
    /\$\{(port|PORT|QUTTY_PORT_OFFSET|QUTTY_WORKTREE_ID)\}/g,
    (_, key: string) => {
      if (key === "port" || key === "PORT") return String(vars.port);
      if (key === "QUTTY_PORT_OFFSET") return String(vars.portOffset);
      if (key === "QUTTY_WORKTREE_ID") return vars.worktreeId ?? "";
      return "";
    },
  );
}

// ---------------------------------------------------------------------------------------------
// Trust Hash & Approval Persistence
// ---------------------------------------------------------------------------------------------

/** Whether a parsed `qutty.yaml` declares any shell commands (`setup` or `devCommand`). */
export function hasExecutableRepoCommands(
  config: Pick<QuttyRepoConfig, "setup" | "devCommand">,
): boolean {
  return config.setup.length > 0 || Boolean(config.devCommand?.trim());
}

/**
 * Compute a deterministic SHA-256 hex fingerprint over `qutty.yaml`'s `setup` + `devCommand`.
 * Any change to executable commands invalidates prior approval and forces re-prompting.
 */
export async function computeRepoConfigTrustHash(
  config: Pick<QuttyRepoConfig, "setup" | "devCommand">,
): Promise<string> {
  const payload = JSON.stringify({
    setup: config.setup,
    devCommand: config.devCommand ?? "",
  });
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(payload),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function parseTrustedRepoHashes(
  raw: string | null | undefined,
): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        typeof k === "string" && k.length > 0 && k.length <= 4096 &&
        typeof v === "string" && /^[0-9a-f]{64}$/.test(v)
      ) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function loadTrustedRepoHashes(): Record<string, string> {
  try {
    return parseTrustedRepoHashes(
      globalThis.localStorage?.getItem(TRUSTED_REPO_HASHES_KEY),
    );
  } catch {
    return {};
  }
}

export function saveTrustedRepoHash(
  repoRoot: string,
  trustHash: string,
): Record<string, string> {
  const next = { ...loadTrustedRepoHashes(), [repoRoot]: trustHash };
  try {
    globalThis.localStorage?.setItem(
      TRUSTED_REPO_HASHES_KEY,
      JSON.stringify(next),
    );
  } catch { /* storage blocked */ }
  return next;
}

export function isRepoConfigTrusted(
  trusted: Readonly<Record<string, string>>,
  repoRoot: string,
  trustHash: string,
): boolean {
  return Boolean(repoRoot && trustHash && trusted[repoRoot] === trustHash);
}

/** Type guard: whether a `WorkspaceSpace` is backed by a linked git worktree. */
export function isTaskSpace(
  space: Partial<TaskSpaceMeta> | undefined | null,
): space is TaskSpaceMeta {
  return Boolean(
    space &&
      typeof space.worktreePath === "string" && space.worktreePath.length > 0 &&
      typeof space.repoRoot === "string" && space.repoRoot.length > 0 &&
      typeof space.branch === "string" && space.branch.length > 0,
  );
}
