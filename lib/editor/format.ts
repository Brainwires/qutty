/**
 * Multi-formatter priority chain, `.editorconfig`-aware fallback formatting, and selection
 * range formatting for Qutty's Built-in Editor (#230).
 *
 * Client-safe and pure (CLI spawning & `.editorconfig` disk traversal live in `desktop/editor.ts`).
 *
 * @module
 */

import {
  applyEditorConfigWhitespace,
  type EditorConfigRules,
  indentUnitFromRules,
} from "./editorconfig.ts";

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

export interface FormatterDetectOptions {
  /** Prefer Biome when `biome.json` / `biome.jsonc` exists in the project. */
  readonly preferBiome?: boolean;
  /** Prefer Prettier when `.prettierrc*` / `prettier.config.*` exists in the project. */
  readonly preferPrettier?: boolean;
  /** Resolved `.editorconfig` rules for indent size / tabs. */
  readonly editorConfig?: EditorConfigRules | null;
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

const BIOME_EXTS = new Set([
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
  "css",
  "graphql",
  "gql",
]);

const PRETTIER_EXTS = new Set([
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
  "mdx",
  "markdown",
  "css",
  "scss",
  "less",
  "html",
  "htm",
  "yaml",
  "yml",
  "graphql",
  "gql",
  "vue",
  "svelte",
  "astro",
]);

const CLANG_FORMAT_EXTS = new Set([
  "c",
  "h",
  "cpp",
  "cc",
  "cxx",
  "hpp",
  "hh",
  "m",
  "mm",
  "java",
  "cs",
  "proto",
]);

const SHELL_EXTS = new Set(["sh", "bash", "zsh"]);

/**
 * Return an ordered fallback chain of CLI formatters for `path`, honoring project preferences
 * (`biome.json`, `.prettierrc`) and `.editorconfig` indent rules.
 */
export function detectFormatterCommands(
  path: string,
  opts: FormatterDetectOptions = {},
): FormatterCommand[] {
  const ext = extOf(path);
  const out: FormatterCommand[] = [];
  const indent = opts.editorConfig?.indentSize ?? opts.editorConfig?.tabWidth;
  const useTabs = opts.editorConfig?.indentStyle === "tab";

  // Web / JS / TS / JSON / CSS / HTML / YAML / Markdown / GraphQL / Svelte / Vue / Astro
  const biomeCmd: FormatterCommand | null = BIOME_EXTS.has(ext)
    ? {
      label: "biome format",
      program: "biome",
      args: ["format", "--stdin-file-path", path],
    }
    : null;
  const prettierCmd: FormatterCommand | null = PRETTIER_EXTS.has(ext)
    ? {
      label: "prettier",
      program: "prettier",
      args: [
        "--stdin-filepath",
        path,
        ...(indent ? ["--tab-width", String(indent)] : []),
        ...(useTabs ? ["--use-tabs"] : []),
      ],
    }
    : null;
  const denoCmd: FormatterCommand | null = DENO_FMT_EXTS.has(ext)
    ? {
      label: "deno fmt",
      program: "deno",
      args: [
        "fmt",
        `--ext=${ext}`,
        ...(indent ? [`--indent-width=${indent}`] : []),
        ...(useTabs ? ["--use-tabs"] : []),
        "-",
      ],
    }
    : null;

  if (opts.preferBiome) {
    if (biomeCmd) out.push(biomeCmd);
    if (prettierCmd) out.push(prettierCmd);
    if (denoCmd) out.push(denoCmd);
  } else if (opts.preferPrettier) {
    if (prettierCmd) out.push(prettierCmd);
    if (biomeCmd) out.push(biomeCmd);
    if (denoCmd) out.push(denoCmd);
  } else {
    if (denoCmd) out.push(denoCmd);
    if (biomeCmd) out.push(biomeCmd);
    if (prettierCmd) out.push(prettierCmd);
  }
  if (out.length > 0) return out;

  if (ext === "rs") {
    return [{
      label: "rustfmt",
      program: "rustfmt",
      args: ["--emit=stdout"],
    }];
  }
  if (ext === "go") {
    return [
      { label: "gofmt", program: "gofmt", args: [] },
      { label: "goimports", program: "goimports", args: [] },
    ];
  }
  if (ext === "py" || ext === "pyi") {
    return [
      {
        label: "ruff format",
        program: "ruff",
        args: ["format", "--stdin-filename", path, "-"],
      },
      {
        label: "black",
        program: "black",
        args: ["--stdin-filename", path, "-"],
      },
    ];
  }
  if (CLANG_FORMAT_EXTS.has(ext)) {
    return [{
      label: "clang-format",
      program: "clang-format",
      args: [`--assume-filename=${path}`],
    }];
  }
  if (SHELL_EXTS.has(ext)) {
    return [{
      label: "shfmt",
      program: "shfmt",
      args: [
        "-i",
        useTabs ? "0" : String(indent ?? 2),
        "-filename",
        path,
      ],
    }];
  }
  if (ext === "toml") {
    return [{ label: "taplo fmt", program: "taplo", args: ["fmt", "-"] }];
  }
  if (ext === "zig" || ext === "zon") {
    return [{ label: "zig fmt", program: "zig", args: ["fmt", "--stdin"] }];
  }
  if (ext === "swift") {
    return [
      { label: "swift-format", program: "swift-format", args: ["format"] },
      { label: "swiftformat", program: "swiftformat", args: ["stdin"] },
    ];
  }
  if (ext === "kt" || ext === "kts") {
    return [{ label: "ktfmt", program: "ktfmt", args: ["-"] }];
  }
  if (ext === "tf" || ext === "tfvars" || ext === "hcl") {
    return [{
      label: "terraform fmt",
      program: "terraform",
      args: ["fmt", "-"],
    }];
  }
  if (ext === "nix") {
    return [
      { label: "nixfmt", program: "nixfmt", args: [] },
      { label: "alejandra", program: "alejandra", args: ["-q", "-"] },
    ];
  }
  if (ext === "rb" || ext === "rake") {
    return [{
      label: "rubocop",
      program: "rubocop",
      args: ["--autocorrect", "--stdin", path, "--stderr"],
    }];
  }
  if (ext === "lua") {
    return [{ label: "stylua", program: "stylua", args: ["-"] }];
  }
  if (ext === "dart") {
    return [{ label: "dart format", program: "dart", args: ["format"] }];
  }
  if (ext === "ex" || ext === "exs") {
    return [{ label: "mix format", program: "mix", args: ["format", "-"] }];
  }
  if (ext === "sql") {
    return [{ label: "sql-formatter", program: "sql-formatter", args: [] }];
  }
  if (ext === "xml" || ext === "svg") {
    return [{ label: "xmllint", program: "xmllint", args: ["--format", "-"] }];
  }
  return [];
}

/** Backwards-compatible helper returning the primary external CLI formatter command. */
export function detectFormatterCommand(
  path: string,
  opts?: FormatterDetectOptions,
): FormatterCommand | undefined {
  return detectFormatterCommands(path, opts)[0];
}

/** Minimal deterministic SQL keyword formatter when `sql-formatter` is not installed. */
function formatSqlBuiltin(text: string): string {
  const clauses = [
    "SELECT",
    "FROM",
    "WHERE",
    "INNER JOIN",
    "LEFT JOIN",
    "RIGHT JOIN",
    "FULL JOIN",
    "JOIN",
    "GROUP BY",
    "ORDER BY",
    "HAVING",
    "LIMIT",
    "OFFSET",
    "UNION",
    "VALUES",
    "SET",
    "RETURNING",
  ];
  let out = text.trim();
  for (const kw of clauses) {
    const re = new RegExp(`\\b${kw.replace(" ", "\\s+")}\\b`, "gi");
    out = out.replace(re, kw);
  }
  return out
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/g, ""))
    .join("\n") + "\n";
}

/**
 * Pure deterministic fallback formatter when no external CLI formatter is available:
 * pretty-prints `.json` (honoring `.editorconfig` indent), normalizes SQL clauses for `.sql`,
 * and applies `.editorconfig` whitespace / EOL rules cleanly.
 */
export function formatFallback(
  text: string,
  path: string,
  rules?: EditorConfigRules | null,
): EditorFormatResult {
  const ext = extOf(path);
  const unit = indentUnitFromRules(rules);

  if (ext === "json") {
    try {
      const parsed = JSON.parse(text);
      let formatted = `${JSON.stringify(parsed, null, unit)}\n`;
      if (rules) formatted = applyEditorConfigWhitespace(formatted, rules);
      return {
        formatted,
        changed: formatted !== text,
        formatter: "builtin-json",
      };
    } catch { /* fall through to whitespace cleanup */ }
  }

  if (ext === "sql") {
    let formatted = formatSqlBuiltin(text);
    if (rules) formatted = applyEditorConfigWhitespace(formatted, rules);
    return {
      formatted,
      changed: formatted !== text,
      formatter: "builtin-sql",
    };
  }

  if (rules && rules.matchedFiles.length > 0) {
    const formatted = applyEditorConfigWhitespace(text, rules);
    return {
      formatted,
      changed: formatted !== text,
      formatter: "editorconfig",
    };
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

/**
 * Format only the selected character range `[start, end]` when LSP rangeFormatting is unavailable,
 * preserving the selection's base indentation.
 */
export function formatSelectionFallback(
  text: string,
  start: number,
  end: number,
  path: string,
  rules?: EditorConfigRules | null,
): EditorFormatResult {
  const s = Math.max(0, Math.min(start, text.length));
  const e = Math.max(s, Math.min(end, text.length));
  if (s === e) return { formatted: text, changed: false, formatter: "none" };

  const blockStart = text.lastIndexOf("\n", Math.max(0, s - 1)) + 1;
  let blockEnd = text.indexOf("\n", e);
  if (blockEnd < 0) blockEnd = text.length;

  const selectedBlock = text.slice(blockStart, blockEnd);
  const firstIndent = /^([ \t]*)/.exec(selectedBlock)?.[1] ?? "";
  const unit = indentUnitFromRules(rules);

  // If valid JSON slice, pretty-print and re-indent to match surrounding block.
  const trimmed = selectedBlock.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      const pretty = JSON.stringify(JSON.parse(trimmed), null, unit)
        .split("\n")
        .map((l) => `${firstIndent}${l}`)
        .join("\n");
      const formatted = text.slice(0, blockStart) + pretty +
        text.slice(blockEnd);
      return {
        formatted,
        changed: formatted !== text,
        formatter: "builtin-json-selection",
      };
    } catch { /* fall through */ }
  }

  const ext = extOf(path);
  let cleaned = selectedBlock
    .split("\n")
    .map((l) => l.replace(/[ \t]+$/g, ""))
    .join("\n");
  if (ext === "sql") {
    cleaned = formatSqlBuiltin(cleaned).trimEnd();
  }
  const formatted = text.slice(0, blockStart) + cleaned + text.slice(blockEnd);
  return {
    formatted,
    changed: formatted !== text,
    formatter: "builtin-selection",
  };
}
