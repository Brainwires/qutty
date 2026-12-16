/**
 * Formatter detection & pure client-safe fallback formatting for Qutty's Built-in Editor.
 *
 * @module
 */

export interface EditorFormatResult {
  formatted: string;
  changed: boolean;
  formatter: string;
}

export interface FormatterCommand {
  label: string;
  program: string;
  args: string[];
}

function extOf(path: string): string {
  const base = path.slice(
    Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1,
  );
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

const DENO_FMT_EXTS = new Set([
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
  "md",
  "markdown",
  "css",
  "scss",
  "html",
  "htm",
  "yaml",
  "yml",
]);

/** Select the preferred external CLI formatter command for a given file path. */
export function detectFormatterCommand(
  path: string,
): FormatterCommand | undefined {
  const ext = extOf(path);
  if (DENO_FMT_EXTS.has(ext)) {
    return {
      label: "deno fmt",
      program: "deno",
      args: ["fmt", `--ext=${ext}`, "-"],
    };
  }
  if (ext === "rs") {
    return { label: "rustfmt", program: "rustfmt", args: ["--emit=stdout"] };
  }
  if (ext === "go") {
    return { label: "gofmt", program: "gofmt", args: [] };
  }
  if (ext === "py") {
    return {
      label: "ruff format",
      program: "ruff",
      args: ["format", "--stdin-filename", path, "-"],
    };
  }
  return undefined;
}

/**
 * Pure deterministic fallback formatter when no external CLI formatter is available:
 * pretty-prints valid `.json`, otherwise trims trailing whitespace and normalizes final newline.
 */
export function formatFallback(text: string, path: string): EditorFormatResult {
  const ext = extOf(path);
  if (ext === "json") {
    try {
      const parsed = JSON.parse(text);
      const formatted = `${JSON.stringify(parsed, null, 2)}\n`;
      return {
        formatted,
        changed: formatted !== text,
        formatter: "builtin-json",
      };
    } catch { /* fall through to whitespace cleanup */ }
  }
  const normalized = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n");
  const formatted = normalized.length > 0 && !normalized.endsWith("\n")
    ? `${normalized}\n`
    : normalized;
  return {
    formatted,
    changed: formatted !== text,
    formatter: "builtin-whitespace",
  };
}
