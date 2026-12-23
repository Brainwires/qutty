/**
 * Pure `.editorconfig` parser, glob matcher, and whitespace/indent enforcer for Qutty's Editor (#230).
 *
 * Follows the EditorConfig specification (https://editorconfig.org/):
 * - Walks from the file's directory upward until `root = true`
 * - Evaluates sections top-to-bottom using EditorConfig globs (`*`, `**`, `?`, `{a,b}`, `{1..9}`, `[abc]`)
 * - Resolves `indent_style`, `indent_size`, `tab_width`, `end_of_line`, `trim_trailing_whitespace`,
 *   `insert_final_newline`, and `max_line_length`
 *
 * Client-safe and pure (disk traversal lives in `desktop/editor.ts`).
 *
 * @module
 */

export type EditorConfigIndentStyle = "space" | "tab";
export type EditorConfigEol = "lf" | "crlf" | "cr";

export interface EditorConfigRules {
  readonly indentStyle?: EditorConfigIndentStyle;
  readonly indentSize?: number;
  readonly tabWidth?: number;
  readonly endOfLine?: EditorConfigEol;
  readonly trimTrailingWhitespace?: boolean;
  readonly insertFinalNewline?: boolean;
  readonly maxLineLength?: number;
  /** Paths of `.editorconfig` files that matched this buffer. */
  readonly matchedFiles: readonly string[];
}

export interface EditorConfigSection {
  readonly pattern: string;
  readonly props: Readonly<Record<string, string>>;
}

export interface ParsedEditorConfig {
  readonly root: boolean;
  readonly sections: readonly EditorConfigSection[];
}

export interface EditorConfigFileInput {
  /** Directory containing this `.editorconfig` file (e.g. `/repo/src`). */
  readonly dir: string;
  /** Full path to the `.editorconfig` file (e.g. `/repo/src/.editorconfig`). */
  readonly path: string;
  readonly content: string;
}

/** Parse one `.editorconfig` file into `root` flag and ordered glob sections. */
export function parseEditorConfig(content: string): ParsedEditorConfig {
  let root = false;
  const sections: { pattern: string; props: Record<string, string> }[] = [];
  let current: { pattern: string; props: Record<string, string> } | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;

    if (line.startsWith("[") && line.endsWith("]") && line.length > 2) {
      current = { pattern: line.slice(1, -1).trim(), props: {} };
      sections.push(current);
      continue;
    }

    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const val = line.slice(eq + 1).trim().toLowerCase();
    if (!current) {
      if (key === "root" && val === "true") root = true;
    } else {
      current.props[key] = val;
    }
  }

  return { root, sections };
}

/** Compile an EditorConfig section glob pattern to a RegExp matched against a relative POSIX path. */
function compileEditorConfigGlob(pattern: string): RegExp | null {
  const norm = pattern.replace(/\\/g, "/");
  // Patterns without `/` match the basename anywhere under the config directory.
  const matchBasenameOnly = !norm.includes("/");
  const src = matchBasenameOnly
    ? norm
    : norm.startsWith("/")
    ? norm.slice(1)
    : norm;

  let re = "^";
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "*") {
      if (src[i + 1] === "*") {
        if (src[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 3;
        } else {
          re += ".*";
          i += 2;
        }
      } else {
        re += "[^/]*";
        i++;
      }
    } else if (ch === "?") {
      re += "[^/]";
      i++;
    } else if (ch === "{") {
      const close = src.indexOf("}", i + 1);
      if (close > i) {
        const inner = src.slice(i + 1, close);
        const range = /^(-?\d+)\.\.(-?\d+)$/.exec(inner);
        if (range) {
          const a = Number(range[1]);
          const b = Number(range[2]);
          const lo = Math.min(a, b);
          const hi = Math.max(a, b);
          const nums: string[] = [];
          for (let n = lo; n <= hi && nums.length < 200; n++) {
            nums.push(String(n));
          }
          re += `(?:${nums.join("|")})`;
        } else {
          const alts = inner.split(",").map((part) =>
            part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
          );
          re += `(?:${alts.join("|")})`;
        }
        i = close + 1;
      } else {
        re += "\\{";
        i++;
      }
    } else if (ch === "[") {
      const close = src.indexOf("]", i + 1);
      if (close > i) {
        let cls = src.slice(i + 1, close);
        if (cls.startsWith("!")) cls = `^${cls.slice(1)}`;
        re += `[${cls}]`;
        i = close + 1;
      } else {
        re += "\\[";
        i++;
      }
    } else if (/[.+^$()|\\]/.test(ch)) {
      re += `\\${ch}`;
      i++;
    } else {
      re += ch;
      i++;
    }
  }
  re += "$";
  try {
    return new RegExp(re);
  } catch {
    return null;
  }
}

/** Check whether `relPath` (relative to the `.editorconfig` directory) matches `pattern`. */
export function matchEditorConfigGlob(
  pattern: string,
  relPath: string,
): boolean {
  const normRel = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const re = compileEditorConfigGlob(pattern);
  if (!re) return false;
  if (!pattern.includes("/")) {
    const base = normRel.slice(normRel.lastIndexOf("/") + 1);
    return re.test(base);
  }
  return re.test(normRel);
}

/**
 * Resolve effective EditorConfig rules for `filePath` given `.editorconfig` files ordered
 * from closest directory to farthest ancestor (stops once a `root = true` config is reached).
 */
export function resolveEditorConfig(
  configsClosestFirst: readonly EditorConfigFileInput[],
  filePath: string,
): EditorConfigRules {
  // Stop at the closest `root = true`, then apply outermost -> innermost so closer wins.
  const chain: { file: EditorConfigFileInput; parsed: ParsedEditorConfig }[] =
    [];
  for (const file of configsClosestFirst) {
    const parsed = parseEditorConfig(file.content);
    chain.push({ file, parsed });
    if (parsed.root) break;
  }
  chain.reverse();

  const normFile = filePath.replace(/\\/g, "/");
  let indentStyle: EditorConfigIndentStyle | undefined;
  let indentSize: number | undefined;
  let tabWidth: number | undefined;
  let endOfLine: EditorConfigEol | undefined;
  let trimTrailingWhitespace: boolean | undefined;
  let insertFinalNewline: boolean | undefined;
  let maxLineLength: number | undefined;
  const matchedFiles: string[] = [];

  for (const { file, parsed } of chain) {
    const normDir = file.dir.replace(/\\/g, "/").replace(/\/+$/, "");
    const rel = normFile.startsWith(`${normDir}/`)
      ? normFile.slice(normDir.length + 1)
      : normFile.slice(normFile.lastIndexOf("/") + 1);
    let fileMatched = false;

    for (const sec of parsed.sections) {
      if (!matchEditorConfigGlob(sec.pattern, rel)) continue;
      fileMatched = true;
      const p = sec.props;
      if (p.indent_style === "space" || p.indent_style === "tab") {
        indentStyle = p.indent_style;
      }
      if (p.indent_size) {
        if (p.indent_size === "tab") {
          indentSize = tabWidth ?? 4;
        } else {
          const n = Number.parseInt(p.indent_size, 10);
          if (Number.isInteger(n) && n >= 1 && n <= 16) indentSize = n;
        }
      }
      if (p.tab_width) {
        const n = Number.parseInt(p.tab_width, 10);
        if (Number.isInteger(n) && n >= 1 && n <= 16) tabWidth = n;
      }
      if (
        p.end_of_line === "lf" || p.end_of_line === "crlf" ||
        p.end_of_line === "cr"
      ) {
        endOfLine = p.end_of_line;
      }
      if (p.trim_trailing_whitespace === "true") trimTrailingWhitespace = true;
      else if (p.trim_trailing_whitespace === "false") {
        trimTrailingWhitespace = false;
      }
      if (p.insert_final_newline === "true") insertFinalNewline = true;
      else if (p.insert_final_newline === "false") insertFinalNewline = false;
      if (p.max_line_length && p.max_line_length !== "off") {
        const n = Number.parseInt(p.max_line_length, 10);
        if (Number.isInteger(n) && n >= 20 && n <= 500) maxLineLength = n;
      }
    }
    if (fileMatched) matchedFiles.push(file.path);
  }

  return {
    ...(indentStyle ? { indentStyle } : {}),
    ...(indentSize !== undefined ? { indentSize } : {}),
    ...(tabWidth !== undefined ? { tabWidth } : {}),
    ...(endOfLine ? { endOfLine } : {}),
    ...(trimTrailingWhitespace !== undefined ? { trimTrailingWhitespace } : {}),
    ...(insertFinalNewline !== undefined ? { insertFinalNewline } : {}),
    ...(maxLineLength !== undefined ? { maxLineLength } : {}),
    matchedFiles,
  };
}

/** Return the string inserted when pressing Tab (respecting `.editorconfig`). */
export function indentUnitFromRules(rules?: EditorConfigRules | null): string {
  if (!rules) return "  ";
  if (rules.indentStyle === "tab") return "\t";
  const sz = rules.indentSize ?? rules.tabWidth ?? 2;
  return " ".repeat(Math.max(1, Math.min(8, sz)));
}

/** Apply `.editorconfig` whitespace & line-ending rules cleanly to a text buffer. */
export function applyEditorConfigWhitespace(
  text: string,
  rules?: EditorConfigRules | null,
): string {
  if (!rules) return text;
  let out = text;
  const eol = rules.endOfLine === "crlf"
    ? "\r\n"
    : rules.endOfLine === "cr"
    ? "\r"
    : "\n";
  // Normalize to LF internally for line processing.
  let lines = out.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  if (rules.trimTrailingWhitespace) {
    lines = lines.map((l) => l.replace(/[ \t]+$/g, ""));
  }
  out = lines.join(rules.endOfLine ? eol : "\n");
  if (rules.insertFinalNewline === true && out.length > 0) {
    const ending = rules.endOfLine ? eol : "\n";
    if (!out.endsWith(ending)) out += ending;
  } else if (rules.insertFinalNewline === false) {
    out = out.replace(/(?:\r\n|\r|\n)+$/, "");
  }
  return out;
}
