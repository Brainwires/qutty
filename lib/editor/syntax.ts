/**
 * Zero-dependency, theme-native syntax highlighter and in-file search matcher for Qutty's
 * built-in Editor tile (and reusable in diffs) — expanded for VS Code language parity (#230).
 *
 * Features:
 * - 32+ language families / 95+ extensions + filename matching (`Dockerfile`, `Makefile`,
 *   `Justfile`, `Gemfile`, `Caddyfile`, `.env`, `.gitignore`, etc.) + shebang sniffing
 * - Embedded sub-language highlighting (`<script>`/`<style>` in HTML/Vue/Svelte/Astro and
 *   fenced code blocks in Markdown/MDX)
 * - VS Code-style Rainbow Bracket Pair Colorization (`.tok-br-0/1/2` & `.tok-br-err`)
 * - LSP Semantic Token overlay support (`SemanticTokenSpan`)
 *
 * Produces escaped HTML spans using `.tok-*` classes mapped to Qutty's CSS palette variables.
 * Client-safe and pure.
 *
 * @module
 */

export type TokenKind =
  | "plain"
  | "keyword"
  | "type"
  | "string"
  | "comment"
  | "number"
  | "operator"
  | "function"
  | "property"
  | "tag"
  | "attr"
  | "punctuation"
  | "decorator"
  | "diff-add"
  | "diff-del"
  | "diff-hunk";

export interface SyntaxToken {
  kind: TokenKind;
  text: string;
}

export interface FindOptions {
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
}

export interface TextMatch {
  start: number;
  end: number;
  line: number;
  col: number;
}

/** One decoded LSP semantic token span overlaid onto syntax highlighting. */
export interface SemanticTokenSpan {
  /** 0-based UTF-16 character offset in the document. */
  readonly start: number;
  readonly end: number;
  readonly kind: TokenKind;
}

export interface HighlightCodeOptions {
  /** Manual language family override (from status bar language picker). */
  readonly languageOverride?: string;
  /** Enable VS Code-style cycling rainbow bracket pair colorization (default true). */
  readonly rainbowBrackets?: boolean;
  /** Optional decoded LSP semantic token overlays. */
  readonly semanticTokens?: readonly SemanticTokenSpan[];
}

export type LangFamily =
  | "js"
  | "rust"
  | "python"
  | "go"
  | "c"
  | "java"
  | "csharp"
  | "kotlin"
  | "swift"
  | "ruby"
  | "php"
  | "lua"
  | "zig"
  | "dart"
  | "elixir"
  | "scala"
  | "graphql"
  | "dockerfile"
  | "makefile"
  | "nix"
  | "hcl"
  | "diff"
  | "ini"
  | "prisma"
  | "latex"
  | "nginx"
  | "csv"
  | "json"
  | "css"
  | "html"
  | "shell"
  | "yaml"
  | "toml"
  | "sql"
  | "markdown"
  | "proto"
  | "plain";

export interface EditorLanguageSpec {
  readonly id: LangFamily;
  readonly label: string;
  readonly extensions: readonly string[];
}

/** All languages selectable in Qutty's Editor status-bar language mode picker. */
export const EDITOR_LANGUAGES: readonly EditorLanguageSpec[] = [
  { id: "plain", label: "Plain Text", extensions: ["txt", "log"] },
  {
    id: "js",
    label: "TypeScript / JavaScript",
    extensions: ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"],
  },
  { id: "rust", label: "Rust", extensions: ["rs"] },
  { id: "python", label: "Python", extensions: ["py", "pyi", "pyw"] },
  { id: "go", label: "Go", extensions: ["go", "mod"] },
  {
    id: "c",
    label: "C / C++ / Obj-C",
    extensions: ["c", "h", "cpp", "cc", "cxx", "hpp", "hh", "m", "mm"],
  },
  { id: "java", label: "Java", extensions: ["java"] },
  { id: "csharp", label: "C#", extensions: ["cs"] },
  { id: "kotlin", label: "Kotlin", extensions: ["kt", "kts"] },
  { id: "swift", label: "Swift", extensions: ["swift"] },
  { id: "ruby", label: "Ruby", extensions: ["rb", "rake", "gemspec"] },
  { id: "php", label: "PHP", extensions: ["php", "phtml"] },
  { id: "lua", label: "Lua", extensions: ["lua"] },
  { id: "zig", label: "Zig", extensions: ["zig", "zon"] },
  { id: "dart", label: "Dart", extensions: ["dart"] },
  { id: "elixir", label: "Elixir", extensions: ["ex", "exs"] },
  { id: "scala", label: "Scala", extensions: ["scala", "sc", "sbt"] },
  { id: "graphql", label: "GraphQL", extensions: ["graphql", "gql"] },
  { id: "json", label: "JSON / JSONC", extensions: ["json", "jsonc", "json5"] },
  {
    id: "css",
    label: "CSS / SCSS / Less",
    extensions: ["css", "scss", "less"],
  },
  {
    id: "html",
    label: "HTML / XML / Svelte / Vue",
    extensions: ["html", "htm", "xml", "svg", "svelte", "vue", "astro"],
  },
  {
    id: "shell",
    label: "Shell / PowerShell",
    extensions: ["sh", "bash", "zsh", "fish", "ps1", "psm1", "bat", "cmd"],
  },
  { id: "yaml", label: "YAML", extensions: ["yml", "yaml"] },
  { id: "toml", label: "TOML", extensions: ["toml"] },
  { id: "sql", label: "SQL", extensions: ["sql"] },
  {
    id: "markdown",
    label: "Markdown / MDX",
    extensions: ["md", "mdx", "markdown"],
  },
  { id: "proto", label: "Protobuf", extensions: ["proto"] },
  { id: "dockerfile", label: "Dockerfile", extensions: ["dockerfile"] },
  {
    id: "makefile",
    label: "Makefile / Justfile",
    extensions: ["mk", "mak", "just"],
  },
  { id: "nix", label: "Nix", extensions: ["nix"] },
  { id: "hcl", label: "Terraform / HCL", extensions: ["tf", "tfvars", "hcl"] },
  { id: "diff", label: "Diff / Patch", extensions: ["diff", "patch"] },
  {
    id: "ini",
    label: "INI / .env / Properties",
    extensions: [
      "ini",
      "cfg",
      "env",
      "properties",
      "editorconfig",
      "gitignore",
    ],
  },
  { id: "prisma", label: "Prisma", extensions: ["prisma"] },
  { id: "latex", label: "LaTeX", extensions: ["tex", "sty", "cls"] },
  { id: "nginx", label: "Nginx / Caddy", extensions: ["conf"] },
  { id: "csv", label: "CSV / TSV", extensions: ["csv", "tsv"] },
];

const VALID_FAMILIES = new Set<string>(EDITOR_LANGUAGES.map((l) => l.id));

const FAMILY_BY_EXT: Readonly<Record<string, LangFamily>> = {
  ts: "js",
  tsx: "js",
  mts: "js",
  cts: "js",
  js: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  rs: "rust",
  py: "python",
  pyi: "python",
  pyw: "python",
  go: "go",
  c: "c",
  h: "c",
  cpp: "c",
  cc: "c",
  cxx: "c",
  hpp: "c",
  hh: "c",
  m: "c",
  mm: "c",
  java: "java",
  cs: "csharp",
  kt: "kotlin",
  kts: "kotlin",
  swift: "swift",
  rb: "ruby",
  rake: "ruby",
  gemspec: "ruby",
  php: "php",
  phtml: "php",
  lua: "lua",
  zig: "zig",
  zon: "zig",
  dart: "dart",
  ex: "elixir",
  exs: "elixir",
  scala: "scala",
  sc: "scala",
  sbt: "scala",
  graphql: "graphql",
  gql: "graphql",
  json: "json",
  jsonc: "json",
  json5: "json",
  css: "css",
  scss: "css",
  less: "css",
  html: "html",
  htm: "html",
  xml: "html",
  svg: "html",
  svelte: "html",
  vue: "html",
  astro: "html",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  fish: "shell",
  ps1: "shell",
  psm1: "shell",
  bat: "shell",
  cmd: "shell",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  sql: "sql",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  proto: "proto",
  dockerfile: "dockerfile",
  mk: "makefile",
  mak: "makefile",
  just: "makefile",
  nix: "nix",
  tf: "hcl",
  tfvars: "hcl",
  hcl: "hcl",
  diff: "diff",
  patch: "diff",
  ini: "ini",
  cfg: "ini",
  env: "ini",
  properties: "ini",
  prisma: "prisma",
  tex: "latex",
  sty: "latex",
  cls: "latex",
  conf: "nginx",
  csv: "csv",
  tsv: "csv",
};

const FAMILY_BY_BASENAME: Readonly<Record<string, LangFamily>> = {
  dockerfile: "dockerfile",
  containerfile: "dockerfile",
  makefile: "makefile",
  gnumakefile: "makefile",
  justfile: "makefile",
  gemfile: "ruby",
  rakefile: "ruby",
  podfile: "ruby",
  fastfile: "ruby",
  appfile: "ruby",
  caddyfile: "nginx",
  "nginx.conf": "nginx",
  "go.mod": "go",
  "go.sum": "plain",
  ".env": "ini",
  ".editorconfig": "ini",
  ".gitignore": "ini",
  ".dockerignore": "ini",
  ".npmrc": "ini",
  ".gitconfig": "ini",
  ".bashrc": "shell",
  ".bash_profile": "shell",
  ".zshrc": "shell",
  ".zprofile": "shell",
  ".profile": "shell",
  "cmakelists.txt": "makefile",
};

const FENCE_ALIAS_TO_FAMILY: Readonly<Record<string, LangFamily>> = {
  ...FAMILY_BY_EXT,
  typescript: "js",
  javascript: "js",
  rust: "rust",
  python: "python",
  py3: "python",
  golang: "go",
  "c++": "c",
  objc: "c",
  "c#": "csharp",
  csharp: "csharp",
  kotlin: "kotlin",
  swift: "swift",
  ruby: "ruby",
  php: "php",
  lua: "lua",
  zig: "zig",
  dart: "dart",
  elixir: "elixir",
  scala: "scala",
  graphql: "graphql",
  shell: "shell",
  console: "shell",
  powershell: "shell",
  pwsh: "shell",
  docker: "dockerfile",
  make: "makefile",
  terraform: "hcl",
  hcl: "hcl",
  nix: "nix",
  ini: "ini",
  dotenv: "ini",
  latex: "latex",
  nginx: "nginx",
  protobuf: "proto",
};

const KEYWORDS: Readonly<Partial<Record<LangFamily, ReadonlySet<string>>>> = {
  js: new Set([
    "as",
    "async",
    "await",
    "break",
    "case",
    "catch",
    "class",
    "const",
    "continue",
    "debugger",
    "default",
    "delete",
    "do",
    "else",
    "enum",
    "export",
    "extends",
    "false",
    "finally",
    "for",
    "from",
    "function",
    "if",
    "implements",
    "import",
    "in",
    "instanceof",
    "interface",
    "keyof",
    "let",
    "new",
    "null",
    "of",
    "override",
    "private",
    "protected",
    "public",
    "readonly",
    "return",
    "satisfies",
    "static",
    "super",
    "switch",
    "this",
    "throw",
    "true",
    "try",
    "type",
    "typeof",
    "undefined",
    "var",
    "void",
    "while",
    "yield",
  ]),
  rust: new Set([
    "as",
    "async",
    "await",
    "break",
    "const",
    "continue",
    "crate",
    "dyn",
    "else",
    "enum",
    "extern",
    "false",
    "fn",
    "for",
    "if",
    "impl",
    "in",
    "let",
    "loop",
    "match",
    "mod",
    "move",
    "mut",
    "pub",
    "ref",
    "return",
    "self",
    "Self",
    "static",
    "struct",
    "super",
    "trait",
    "true",
    "type",
    "unsafe",
    "use",
    "where",
    "while",
  ]),
  python: new Set([
    "and",
    "as",
    "assert",
    "async",
    "await",
    "break",
    "case",
    "class",
    "continue",
    "def",
    "del",
    "elif",
    "else",
    "except",
    "False",
    "finally",
    "for",
    "from",
    "global",
    "if",
    "import",
    "in",
    "is",
    "lambda",
    "match",
    "None",
    "nonlocal",
    "not",
    "or",
    "pass",
    "raise",
    "return",
    "True",
    "try",
    "while",
    "with",
    "yield",
  ]),
  go: new Set([
    "break",
    "case",
    "chan",
    "const",
    "continue",
    "default",
    "defer",
    "else",
    "fallthrough",
    "false",
    "for",
    "func",
    "go",
    "goto",
    "if",
    "import",
    "interface",
    "map",
    "nil",
    "package",
    "range",
    "return",
    "select",
    "struct",
    "switch",
    "true",
    "type",
    "var",
  ]),
  c: new Set([
    "auto",
    "bool",
    "break",
    "case",
    "catch",
    "char",
    "class",
    "const",
    "constexpr",
    "continue",
    "default",
    "delete",
    "do",
    "double",
    "else",
    "enum",
    "extern",
    "false",
    "float",
    "for",
    "if",
    "inline",
    "int",
    "long",
    "namespace",
    "new",
    "nullptr",
    "private",
    "protected",
    "public",
    "return",
    "short",
    "signed",
    "sizeof",
    "static",
    "struct",
    "switch",
    "template",
    "this",
    "throw",
    "true",
    "try",
    "typedef",
    "typename",
    "union",
    "unsigned",
    "using",
    "virtual",
    "void",
    "volatile",
    "while",
  ]),
  java: new Set([
    "abstract",
    "assert",
    "boolean",
    "break",
    "byte",
    "case",
    "catch",
    "char",
    "class",
    "const",
    "continue",
    "default",
    "do",
    "double",
    "else",
    "enum",
    "extends",
    "false",
    "final",
    "finally",
    "float",
    "for",
    "if",
    "implements",
    "import",
    "instanceof",
    "int",
    "interface",
    "long",
    "native",
    "new",
    "null",
    "package",
    "private",
    "protected",
    "public",
    "record",
    "return",
    "sealed",
    "short",
    "static",
    "super",
    "switch",
    "synchronized",
    "this",
    "throw",
    "throws",
    "transient",
    "true",
    "try",
    "var",
    "void",
    "volatile",
    "while",
    "yield",
  ]),
  csharp: new Set([
    "abstract",
    "as",
    "async",
    "await",
    "base",
    "bool",
    "break",
    "byte",
    "case",
    "catch",
    "char",
    "checked",
    "class",
    "const",
    "continue",
    "decimal",
    "default",
    "delegate",
    "do",
    "double",
    "else",
    "enum",
    "event",
    "explicit",
    "extern",
    "false",
    "finally",
    "fixed",
    "float",
    "for",
    "foreach",
    "goto",
    "if",
    "implicit",
    "in",
    "init",
    "int",
    "interface",
    "internal",
    "is",
    "lock",
    "long",
    "namespace",
    "new",
    "null",
    "object",
    "operator",
    "out",
    "override",
    "params",
    "partial",
    "private",
    "protected",
    "public",
    "readonly",
    "record",
    "ref",
    "required",
    "return",
    "sbyte",
    "sealed",
    "short",
    "sizeof",
    "stackalloc",
    "static",
    "string",
    "struct",
    "switch",
    "this",
    "throw",
    "true",
    "try",
    "typeof",
    "uint",
    "ulong",
    "unchecked",
    "unsafe",
    "ushort",
    "using",
    "var",
    "virtual",
    "void",
    "volatile",
    "where",
    "while",
    "yield",
  ]),
  kotlin: new Set([
    "abstract",
    "actual",
    "annotation",
    "as",
    "break",
    "by",
    "catch",
    "class",
    "companion",
    "const",
    "constructor",
    "continue",
    "crossinline",
    "data",
    "do",
    "else",
    "enum",
    "expect",
    "external",
    "false",
    "final",
    "finally",
    "for",
    "fun",
    "if",
    "import",
    "in",
    "infix",
    "init",
    "inline",
    "inner",
    "interface",
    "internal",
    "is",
    "lateinit",
    "noinline",
    "null",
    "object",
    "open",
    "operator",
    "out",
    "override",
    "package",
    "private",
    "protected",
    "public",
    "reified",
    "return",
    "sealed",
    "super",
    "suspend",
    "tailrec",
    "this",
    "throw",
    "true",
    "try",
    "typealias",
    "val",
    "var",
    "vararg",
    "when",
    "where",
    "while",
  ]),
  swift: new Set([
    "actor",
    "as",
    "associatedtype",
    "async",
    "await",
    "break",
    "case",
    "catch",
    "class",
    "continue",
    "default",
    "defer",
    "deinit",
    "do",
    "else",
    "enum",
    "extension",
    "fallthrough",
    "false",
    "fileprivate",
    "for",
    "func",
    "guard",
    "if",
    "import",
    "in",
    "indirect",
    "infix",
    "init",
    "inout",
    "internal",
    "is",
    "let",
    "mutating",
    "nil",
    "nonmutating",
    "open",
    "operator",
    "override",
    "private",
    "protocol",
    "public",
    "repeat",
    "rethrows",
    "return",
    "self",
    "Self",
    "some",
    "any",
    "static",
    "struct",
    "subscript",
    "super",
    "switch",
    "throw",
    "throws",
    "true",
    "try",
    "typealias",
    "var",
    "weak",
    "where",
    "while",
  ]),
  ruby: new Set([
    "alias",
    "and",
    "begin",
    "break",
    "case",
    "class",
    "def",
    "defined?",
    "do",
    "else",
    "elsif",
    "end",
    "ensure",
    "false",
    "for",
    "if",
    "in",
    "module",
    "next",
    "nil",
    "not",
    "or",
    "redo",
    "rescue",
    "retry",
    "return",
    "self",
    "super",
    "then",
    "true",
    "undef",
    "unless",
    "until",
    "when",
    "while",
    "yield",
    "require",
    "require_relative",
    "attr_reader",
    "attr_accessor",
  ]),
  php: new Set([
    "abstract",
    "and",
    "array",
    "as",
    "break",
    "callable",
    "case",
    "catch",
    "class",
    "clone",
    "const",
    "continue",
    "declare",
    "default",
    "do",
    "echo",
    "else",
    "elseif",
    "empty",
    "enddeclare",
    "endfor",
    "endforeach",
    "endif",
    "endswitch",
    "endwhile",
    "enum",
    "extends",
    "false",
    "final",
    "finally",
    "fn",
    "for",
    "foreach",
    "function",
    "global",
    "goto",
    "if",
    "implements",
    "include",
    "include_once",
    "instanceof",
    "interface",
    "isset",
    "list",
    "match",
    "namespace",
    "new",
    "null",
    "or",
    "print",
    "private",
    "protected",
    "public",
    "readonly",
    "require",
    "require_once",
    "return",
    "static",
    "switch",
    "throw",
    "trait",
    "true",
    "try",
    "unset",
    "use",
    "var",
    "while",
    "xor",
    "yield",
  ]),
  lua: new Set([
    "and",
    "break",
    "do",
    "else",
    "elseif",
    "end",
    "false",
    "for",
    "function",
    "goto",
    "if",
    "in",
    "local",
    "nil",
    "not",
    "or",
    "repeat",
    "return",
    "then",
    "true",
    "until",
    "while",
  ]),
  zig: new Set([
    "addrspace",
    "align",
    "allowzero",
    "and",
    "anyframe",
    "anytype",
    "asm",
    "async",
    "await",
    "break",
    "callconv",
    "catch",
    "comptime",
    "const",
    "continue",
    "defer",
    "else",
    "enum",
    "errdefer",
    "error",
    "export",
    "extern",
    "false",
    "fn",
    "for",
    "if",
    "inline",
    "linksection",
    "noalias",
    "noinline",
    "nosuspend",
    "null",
    "opaque",
    "or",
    "orelse",
    "packed",
    "pub",
    "resume",
    "return",
    "struct",
    "suspend",
    "switch",
    "test",
    "threadlocal",
    "true",
    "try",
    "undefined",
    "union",
    "unreachable",
    "usingnamespace",
    "var",
    "volatile",
    "while",
  ]),
  dart: new Set([
    "abstract",
    "as",
    "assert",
    "async",
    "await",
    "base",
    "break",
    "case",
    "catch",
    "class",
    "const",
    "continue",
    "covariant",
    "default",
    "deferred",
    "do",
    "dynamic",
    "else",
    "enum",
    "export",
    "extends",
    "extension",
    "external",
    "factory",
    "false",
    "final",
    "finally",
    "for",
    "get",
    "hide",
    "if",
    "implements",
    "import",
    "in",
    "interface",
    "is",
    "late",
    "library",
    "mixin",
    "new",
    "null",
    "on",
    "operator",
    "part",
    "required",
    "rethrow",
    "return",
    "sealed",
    "set",
    "show",
    "static",
    "super",
    "switch",
    "sync",
    "this",
    "throw",
    "true",
    "try",
    "typedef",
    "var",
    "void",
    "when",
    "while",
    "with",
    "yield",
  ]),
  elixir: new Set([
    "after",
    "and",
    "case",
    "catch",
    "cond",
    "def",
    "defdelegate",
    "defimpl",
    "defmacro",
    "defmodule",
    "defp",
    "defprotocol",
    "defstruct",
    "do",
    "else",
    "end",
    "false",
    "fn",
    "for",
    "if",
    "import",
    "in",
    "nil",
    "not",
    "or",
    "quote",
    "raise",
    "receive",
    "require",
    "rescue",
    "true",
    "try",
    "unless",
    "unquote",
    "use",
    "when",
    "with",
  ]),
  scala: new Set([
    "abstract",
    "case",
    "catch",
    "class",
    "def",
    "do",
    "else",
    "enum",
    "export",
    "extends",
    "false",
    "final",
    "finally",
    "for",
    "given",
    "if",
    "implicit",
    "import",
    "lazy",
    "match",
    "new",
    "null",
    "object",
    "override",
    "package",
    "private",
    "protected",
    "return",
    "sealed",
    "super",
    "then",
    "this",
    "throw",
    "trait",
    "true",
    "try",
    "type",
    "using",
    "val",
    "var",
    "while",
    "with",
    "yield",
  ]),
  graphql: new Set([
    "directive",
    "enum",
    "extend",
    "false",
    "fragment",
    "implements",
    "input",
    "interface",
    "mutation",
    "null",
    "on",
    "query",
    "repeatable",
    "scalar",
    "schema",
    "subscription",
    "true",
    "type",
    "union",
  ]),
  dockerfile: new Set([
    "ADD",
    "ARG",
    "CMD",
    "COPY",
    "ENTRYPOINT",
    "ENV",
    "EXPOSE",
    "FROM",
    "HEALTHCHECK",
    "LABEL",
    "MAINTAINER",
    "ONBUILD",
    "RUN",
    "SHELL",
    "STOPSIGNAL",
    "USER",
    "VOLUME",
    "WORKDIR",
    "AS",
  ]),
  makefile: new Set([
    "define",
    "else",
    "endef",
    "endif",
    "export",
    "if",
    "ifdef",
    "ifeq",
    "ifndef",
    "ifneq",
    "include",
    "override",
    "private",
    "sinclude",
    "unexport",
    "vpath",
  ]),
  nix: new Set([
    "assert",
    "else",
    "false",
    "if",
    "in",
    "inherit",
    "let",
    "null",
    "or",
    "rec",
    "then",
    "true",
    "with",
  ]),
  hcl: new Set([
    "data",
    "dynamic",
    "false",
    "for",
    "for_each",
    "in",
    "locals",
    "module",
    "null",
    "output",
    "provider",
    "resource",
    "terraform",
    "true",
    "variable",
  ]),
  prisma: new Set([
    "datasource",
    "enum",
    "false",
    "generator",
    "model",
    "null",
    "true",
    "type",
    "view",
  ]),
  nginx: new Set([
    "events",
    "http",
    "if",
    "include",
    "limit_except",
    "location",
    "map",
    "proxy_pass",
    "return",
    "rewrite",
    "root",
    "server",
    "server_name",
    "set",
    "stream",
    "try_files",
    "upstream",
    "worker_processes",
  ]),
  shell: new Set([
    "case",
    "do",
    "done",
    "elif",
    "else",
    "esac",
    "export",
    "fi",
    "for",
    "function",
    "if",
    "in",
    "local",
    "readonly",
    "return",
    "set",
    "shift",
    "then",
    "unset",
    "until",
    "while",
  ]),
  sql: new Set([
    "ADD",
    "ALL",
    "ALTER",
    "AND",
    "AS",
    "ASC",
    "BETWEEN",
    "BY",
    "CASE",
    "CREATE",
    "DEFAULT",
    "DELETE",
    "DESC",
    "DISTINCT",
    "DROP",
    "ELSE",
    "END",
    "EXISTS",
    "FOREIGN",
    "FROM",
    "FULL",
    "GROUP",
    "HAVING",
    "IN",
    "INDEX",
    "INNER",
    "INSERT",
    "INTO",
    "IS",
    "JOIN",
    "KEY",
    "LEFT",
    "LIKE",
    "LIMIT",
    "NOT",
    "NULL",
    "OFFSET",
    "ON",
    "OR",
    "ORDER",
    "OUTER",
    "PRIMARY",
    "REFERENCES",
    "RETURNING",
    "RIGHT",
    "SELECT",
    "SET",
    "TABLE",
    "THEN",
    "UNION",
    "UNIQUE",
    "UPDATE",
    "VALUES",
    "VIEW",
    "WHEN",
    "WHERE",
    "WITH",
  ]),
  proto: new Set([
    "enum",
    "extend",
    "import",
    "map",
    "message",
    "oneof",
    "option",
    "optional",
    "package",
    "public",
    "repeated",
    "reserved",
    "returns",
    "rpc",
    "service",
    "stream",
    "syntax",
  ]),
  json: new Set(["true", "false", "null"]),
  yaml: new Set(["true", "false", "null", "yes", "no"]),
  toml: new Set(["true", "false"]),
  ini: new Set(["true", "false", "yes", "no", "on", "off"]),
};

const BUILTIN_TYPES = new Set([
  "string",
  "number",
  "boolean",
  "unknown",
  "never",
  "any",
  "bigint",
  "symbol",
  "object",
  "Record",
  "Promise",
  "Array",
  "Map",
  "Set",
  "Readonly",
  "Partial",
  "Pick",
  "Omit",
  "Uint8Array",
  "usize",
  "isize",
  "u8",
  "u16",
  "u32",
  "u64",
  "u128",
  "i8",
  "i16",
  "i32",
  "i64",
  "i128",
  "f32",
  "f64",
  "str",
  "String",
  "Vec",
  "Option",
  "Result",
  "Box",
  "Arc",
  "int32",
  "int64",
  "uint32",
  "uint64",
  "bytes",
  "Int",
  "Float",
  "Double",
  "Bool",
  "Boolean",
  "Void",
  "Unit",
  "Any",
  "List",
  "Dict",
  "Tuple",
  "Future",
  "Stream",
  "ID",
  "DateTime",
  "BigInt",
  "Decimal",
  "Json",
]);

function baseNameOf(path: string | undefined): string {
  if (!path) return "";
  return path.slice(
    Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1,
  );
}

function extOf(path: string | undefined): string {
  const base = baseNameOf(path);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

/** Detect language family from shebang line (`#!/usr/bin/env python3`, etc.). */
function familyFromShebang(source: string | undefined): LangFamily | null {
  if (!source || !source.startsWith("#!")) return null;
  const firstLine = source.slice(0, Math.min(source.length, 160)).split("\n")[0]
    .toLowerCase();
  if (/\b(?:python|python3|uv)\b/.test(firstLine)) return "python";
  if (/\b(?:deno|node|bun|tsx|ts-node)\b/.test(firstLine)) return "js";
  if (/\b(?:bash|zsh|sh|fish|dash|ksh)\b/.test(firstLine)) return "shell";
  if (/\bruby\b/.test(firstLine)) return "ruby";
  if (/\bphp\b/.test(firstLine)) return "php";
  if (/\blua\b/.test(firstLine)) return "lua";
  if (/\belixir\b/.test(firstLine)) return "elixir";
  if (/\bswift\b/.test(firstLine)) return "swift";
  return null;
}

export function languageFamily(
  path: string | undefined,
  content?: string,
  override?: string,
): LangFamily {
  if (override && VALID_FAMILIES.has(override)) {
    return override as LangFamily;
  }
  const base = baseNameOf(path).toLowerCase();
  if (base) {
    if (FAMILY_BY_BASENAME[base]) return FAMILY_BY_BASENAME[base];
    if (base.startsWith("dockerfile.") || base.endsWith(".dockerfile")) {
      return "dockerfile";
    }
    if (base.startsWith(".env.")) return "ini";
  }
  const ext = extOf(path);
  if (ext && FAMILY_BY_EXT[ext]) return FAMILY_BY_EXT[ext];
  const shebang = familyFromShebang(content);
  if (shebang) return shebang;
  return "plain";
}

/** Resolve a human-readable language display name for a file path + optional override/content. */
export function languageDisplayName(
  path: string | undefined,
  content?: string,
  override?: string,
): string {
  if (override && VALID_FAMILIES.has(override)) {
    return EDITOR_LANGUAGES.find((l) => l.id === override)?.label ?? override;
  }
  const ext = extOf(path);
  const specificByExt: Readonly<Record<string, string>> = {
    ts: "TypeScript",
    tsx: "TypeScript JSX",
    mts: "TypeScript",
    cts: "TypeScript",
    js: "JavaScript",
    jsx: "JavaScript JSX",
    mjs: "JavaScript",
    cjs: "JavaScript",
    scss: "SCSS",
    less: "Less",
    css: "CSS",
    xml: "XML",
    svg: "SVG",
    svelte: "Svelte",
    vue: "Vue",
    astro: "Astro",
    html: "HTML",
    htm: "HTML",
    json: "JSON",
    jsonc: "JSONC",
    json5: "JSON5",
    md: "Markdown",
    mdx: "MDX",
    markdown: "Markdown",
    bash: "Bash",
    zsh: "Zsh",
    fish: "Fish",
    ps1: "PowerShell",
    bat: "Batch",
    cmd: "Batch",
    c: "C",
    h: "C Header",
    cpp: "C++",
    cc: "C++",
    hpp: "C++ Header",
    m: "Objective-C",
    mm: "Objective-C++",
    tf: "Terraform",
    tfvars: "Terraform Vars",
    hcl: "HCL",
    csv: "CSV",
    tsv: "TSV",
  };
  if (ext && specificByExt[ext]) return specificByExt[ext];
  const fam = languageFamily(path, content);
  return EDITOR_LANGUAGES.find((l) => l.id === fam)?.label ?? "Plain Text";
}

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * Core family-specific tokenizer (also called recursively for embedded `<script>` / `<style>`
 * blocks in HTML/Vue/Svelte/Astro and fenced code blocks in Markdown).
 */
function tokenizeFamily(source: string, fam: LangFamily): SyntaxToken[] {
  if (fam === "plain" || !source) {
    return source ? [{ kind: "plain", text: source }] : [];
  }

  const tokens: SyntaxToken[] = [];
  const push = (kind: TokenKind, text: string) => {
    if (!text) return;
    const prev = tokens.at(-1);
    if (prev && prev.kind === kind) prev.text += text;
    else tokens.push({ kind, text });
  };

  // Diff / Patch line-oriented grammar
  if (fam === "diff") {
    const lines = source.split("\n");
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const nl = idx < lines.length - 1 ? "\n" : "";
      if (line.startsWith("@@")) {
        push("diff-hunk", line + nl);
      } else if (line.startsWith("+++") || line.startsWith("---")) {
        push("keyword", line + nl);
      } else if (line.startsWith("+")) {
        push("diff-add", line + nl);
      } else if (line.startsWith("-")) {
        push("diff-del", line + nl);
      } else if (line.startsWith("diff ") || line.startsWith("index ")) {
        push("comment", line + nl);
      } else {
        push("plain", line + nl);
      }
    }
    return tokens;
  }

  // CSV / TSV column-oriented grammar
  if (fam === "csv") {
    const lines = source.split("\n");
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const nl = idx < lines.length - 1 ? "\n" : "";
      if (idx === 0) {
        push("keyword", line + nl);
      } else {
        let j = 0;
        while (j < line.length) {
          const c = line[j];
          if (c === "," || c === "\t") {
            push("punctuation", c);
            j++;
          } else if (c === '"') {
            let k = j + 1;
            while (k < line.length) {
              if (line[k] === '"' && line[k + 1] === '"') k += 2;
              else if (line[k] === '"') {
                k++;
                break;
              } else k++;
            }
            push("string", line.slice(j, k));
            j = k;
          } else {
            let k = j;
            while (k < line.length && line[k] !== "," && line[k] !== "\t") k++;
            const cell = line.slice(j, k);
            push(
              /^-?\d+(?:\.\d+)?$/.test(cell.trim()) ? "number" : "plain",
              cell,
            );
            j = k;
          }
        }
        if (nl) push("plain", nl);
      }
    }
    return tokens;
  }

  const kw = KEYWORDS[fam];
  const hasSlashComment = fam === "js" || fam === "rust" || fam === "go" ||
    fam === "c" || fam === "java" || fam === "csharp" || fam === "kotlin" ||
    fam === "swift" || fam === "php" || fam === "zig" || fam === "dart" ||
    fam === "scala" || fam === "json" || fam === "proto" || fam === "hcl" ||
    fam === "prisma";
  const hasBlockComment = hasSlashComment || fam === "css" || fam === "sql" ||
    fam === "nix";
  const hasHashComment = fam === "python" || fam === "shell" ||
    fam === "yaml" ||
    fam === "toml" || fam === "ruby" || fam === "elixir" || fam === "php" ||
    fam === "graphql" || fam === "dockerfile" || fam === "makefile" ||
    fam === "nix" || fam === "hcl" || fam === "ini" || fam === "nginx";
  const hasDashComment = fam === "sql" || fam === "lua";
  const hasPercentComment = fam === "latex";
  const hasSemicolonComment = fam === "ini";
  const caseInsensitiveKw = fam === "sql" || fam === "dockerfile";

  const len = source.length;
  let i = 0;

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : "";

    // Markdown headings & fenced code blocks with embedded sub-language highlighting
    if (fam === "markdown" && (i === 0 || source[i - 1] === "\n")) {
      if (ch === "#") {
        let j = i;
        while (j < len && source[j] !== "\n") j++;
        push("keyword", source.slice(i, j));
        i = j;
        continue;
      }
      if (source.startsWith("```", i)) {
        const lineEnd = source.indexOf("\n", i);
        const fenceLine = lineEnd < 0
          ? source.slice(i)
          : source.slice(i, lineEnd);
        push("comment", fenceLine);
        if (lineEnd < 0) {
          i = len;
          continue;
        }
        push("plain", "\n");
        const langTag = fenceLine.slice(3).trim().split(/\s+/)[0]
          ?.toLowerCase() ?? "";
        const subFam = FENCE_ALIAS_TO_FAMILY[langTag] ?? "plain";
        // Find closing fence ``` on its own line
        const closeIdx = source.indexOf("\n```", lineEnd);
        if (closeIdx >= 0) {
          const body = source.slice(lineEnd + 1, closeIdx + 1);
          for (const sub of tokenizeFamily(body, subFam)) {
            push(sub.kind, sub.text);
          }
          const closeEnd = source.indexOf("\n", closeIdx + 1);
          const closeLine = closeEnd < 0
            ? source.slice(closeIdx + 1)
            : source.slice(closeIdx + 1, closeEnd);
          push("comment", closeLine);
          i = closeEnd < 0 ? len : closeEnd;
          continue;
        }
        i = lineEnd + 1;
        continue;
      }
    }

    // HTML / Vue / Svelte / Astro comments <!-- ... -->
    if (fam === "html" && source.startsWith("<!--", i)) {
      const end = source.indexOf("-->", i + 4);
      const j = end < 0 ? len : end + 3;
      push("comment", source.slice(i, j));
      i = j;
      continue;
    }

    // Line comments: //, #, --, %, ;
    if (
      (hasSlashComment && ch === "/" && next === "/") ||
      (hasHashComment && ch === "#") ||
      (hasDashComment && ch === "-" && next === "-") ||
      (hasPercentComment && ch === "%") ||
      (hasSemicolonComment && ch === ";" &&
        (i === 0 || source[i - 1] === "\n"))
    ) {
      let j = source.indexOf("\n", i);
      if (j < 0) j = len;
      push("comment", source.slice(i, j));
      i = j;
      continue;
    }

    // Block comments: /* ... */
    if (hasBlockComment && ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const j = end < 0 ? len : end + 2;
      push("comment", source.slice(i, j));
      i = j;
      continue;
    }

    // Triple-quoted strings (Python / Kotlin / Swift / Elixir / Scala)
    if (
      (fam === "python" || fam === "kotlin" || fam === "swift" ||
        fam === "elixir" || fam === "scala") &&
      (source.startsWith('"""', i) || source.startsWith("'''", i))
    ) {
      const delim = source.slice(i, i + 3);
      const end = source.indexOf(delim, i + 3);
      const j = end < 0 ? len : end + 3;
      push("string", source.slice(i, j));
      i = j;
      continue;
    }

    // LaTeX commands `\section`, `\begin`, etc.
    if (fam === "latex" && ch === "\\") {
      const m = /^\\[A-Za-z@*]+/.exec(source.slice(i));
      if (m) {
        push("keyword", m[0]);
        i += m[0].length;
        continue;
      }
    }

    // Decorators / Attributes: `@Component`, `@dataclass`, `#[derive(...)]`
    if (
      ch === "@" &&
      (fam === "js" || fam === "python" || fam === "java" || fam === "kotlin" ||
        fam === "swift" || fam === "dart" || fam === "scala" ||
        fam === "prisma" || fam === "graphql")
    ) {
      const m = /^@[A-Za-z_][A-Za-z0-9_.]*/.exec(source.slice(i));
      if (m) {
        push("decorator", m[0]);
        i += m[0].length;
        continue;
      }
    }

    // Shell / PHP / Makefile variables `$VAR`, `${VAR}`, `$(VAR)`
    if (
      ch === "$" &&
      (fam === "shell" || fam === "php" || fam === "makefile" ||
        fam === "nginx")
    ) {
      const m =
        /^\$(?:\{[A-Za-z0-9_.:-]+\}|\([A-Za-z0-9_.-]+\)|[A-Za-z_][A-Za-z0-9_]*)/
          .exec(source.slice(i));
      if (m) {
        push("property", m[0]);
        i += m[0].length;
        continue;
      }
    }

    // Strings: "...", '...', `...`
    if (
      ch === '"' ||
      (ch === "'" && fam !== "markdown" && fam !== "rust") ||
      (ch === "`" &&
        (fam === "js" || fam === "go" || fam === "shell" ||
          fam === "markdown" || fam === "sql"))
    ) {
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        if (source[j] === "\\" && j + 1 < len) {
          j += 2;
          continue;
        }
        if (source[j] === quote) {
          j++;
          break;
        }
        if (quote !== "`" && source[j] === "\n") break;
        j++;
      }
      const slice = source.slice(i, j);
      if (fam === "json") {
        let k = j;
        while (k < len && (source[k] === " " || source[k] === "\t")) k++;
        push(source[k] === ":" ? "property" : "string", slice);
      } else {
        push("string", slice);
      }
      i = j;
      continue;
    }

    // HTML / Vue / Svelte / Astro tags + embedded <script> / <style> blocks
    if (fam === "html" && ch === "<") {
      const m = /^<\/?([A-Za-z][A-Za-z0-9:._-]*)/.exec(source.slice(i));
      if (m) {
        const isClosing = m[0].startsWith("</");
        const tagName = m[1];
        const lowTag = tagName.toLowerCase();
        push("punctuation", isClosing ? "</" : "<");
        push("tag", tagName);
        i += m[0].length;

        // If opening <script ...> or <style ...>, tokenize its attributes until `>`,
        // then switch grammar to `js` or `css` until `</script>` or `</style>`.
        if (!isClosing && (lowTag === "script" || lowTag === "style")) {
          const gt = source.indexOf(">", i);
          if (gt >= i && source[gt - 1] !== "/") {
            const attrChunk = source.slice(i, gt + 1);
            for (const sub of tokenizeFamily(attrChunk, "html")) {
              push(sub.kind, sub.text);
            }
            i = gt + 1;
            const closeRe = new RegExp(`</${lowTag}\\s*>`, "i");
            const closeMatch = closeRe.exec(source.slice(i));
            if (closeMatch) {
              const body = source.slice(i, i + closeMatch.index);
              const subFam: LangFamily = lowTag === "script" ? "js" : "css";
              for (const sub of tokenizeFamily(body, subFam)) {
                push(sub.kind, sub.text);
              }
              i += closeMatch.index;
            }
          }
        }
        continue;
      }
    }

    // TOML / INI section headers `[table]`
    if (
      (fam === "toml" || fam === "ini") &&
      (i === 0 || source[i - 1] === "\n") && ch === "["
    ) {
      const end = source.indexOf("]", i + 1);
      if (end > i && !source.slice(i, end).includes("\n")) {
        push("type", source.slice(i, end + 1));
        i = end + 1;
        continue;
      }
    }

    // Numbers (hex, binary, octal, float, int)
    if (
      (ch >= "0" && ch <= "9") &&
      (i === 0 || !/[A-Za-z0-9_$]/.test(source[i - 1]))
    ) {
      const m =
        /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/
          .exec(source.slice(i));
      if (m) {
        push("number", m[0]);
        i += m[0].length;
        continue;
      }
    }

    // Identifiers, keywords, types, functions, keys
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_$-]/.test(source[j])) {
        if (
          source[j] === "-" && fam !== "css" && fam !== "html" &&
          fam !== "yaml" && fam !== "nix" && fam !== "makefile"
        ) {
          break;
        }
        j++;
      }
      const word = source.slice(i, j);
      const checkWord = caseInsensitiveKw ? word.toUpperCase() : word;
      let k = j;
      while (k < len && (source[k] === " " || source[k] === "\t")) k++;
      const nextNonSpace = source[k] ?? "";

      if (kw?.has(checkWord)) {
        push("keyword", word);
      } else if (
        (fam === "yaml" || fam === "toml" || fam === "css" || fam === "ini" ||
          fam === "makefile") &&
        (nextNonSpace === ":" || nextNonSpace === "=")
      ) {
        push("property", word);
      } else if (fam === "html" && nextNonSpace === "=") {
        push("attr", word);
      } else if (
        BUILTIN_TYPES.has(word) ||
        (/^[A-Z][A-Za-z0-9_]*$/.test(word) && fam !== "sql" &&
          fam !== "shell" && fam !== "dockerfile" && fam !== "ini" &&
          fam !== "makefile")
      ) {
        push("type", word);
      } else if (nextNonSpace === "(") {
        push("function", word);
      } else {
        push("plain", word);
      }
      i = j;
      continue;
    }

    // Punctuation & operators
    if ("{}[]().,;:".includes(ch)) {
      push("punctuation", ch);
      i++;
      continue;
    }
    if ("=+-*/<>!&|?~^%@".includes(ch)) {
      push("operator", ch);
      i++;
      continue;
    }

    push("plain", ch);
    i++;
  }

  return tokens;
}

/**
 * Tokenize `source` according to the language family inferred from `path` (or `override`).
 */
export function tokenizeCode(
  source: string,
  path: string | undefined,
  override?: string,
): SyntaxToken[] {
  const fam = languageFamily(path, source, override);
  return tokenizeFamily(source, fam);
}

/** Find all occurrences of `query` in `source` (with case, whole-word, and regex support). */
export function findInText(
  source: string,
  query: string,
  opts: FindOptions = {},
): TextMatch[] {
  if (!query || !source) return [];
  let re: RegExp;
  try {
    const escaped = opts.regex
      ? query
      : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = opts.wholeWord ? `\\b(?:${escaped})\\b` : escaped;
    re = new RegExp(pattern, opts.caseSensitive ? "g" : "gi");
  } catch {
    return [];
  }

  const lineStarts: number[] = [0];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "\n") lineStarts.push(i + 1);
  }
  const lineCol = (offset: number): { line: number; col: number } => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - lineStarts[lo] + 1 };
  };

  const out: TextMatch[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    const { line, col } = lineCol(m.index);
    out.push({ start: m.index, end: m.index + m[0].length, line, col });
    if (out.length >= 2000) break;
  }
  return out;
}

const MATCHING_OPEN: Readonly<Record<string, string>> = {
  ")": "(",
  "]": "[",
  "}": "{",
};

/**
 * Render syntax-highlighted HTML for `source`, optionally overlaying:
 * - Find-match `<mark>` tags (`activeMatch` distinct)
 * - VS Code-style cycling rainbow bracket pair classes (`.tok-br-0/1/2` & `.tok-br-err`)
 * - LSP semantic token spans (`opts.semanticTokens`)
 *
 * Always appends a trailing space when ending in `\n` so the backdrop height stays pixel-locked
 * with the `<textarea>`.
 */
export function highlightCodeHtml(
  source: string,
  path: string | undefined,
  matches: readonly TextMatch[] = [],
  activeMatch = -1,
  opts: HighlightCodeOptions = {},
): string {
  const baseTokens = tokenizeCode(source, path, opts.languageOverride);
  const rainbow = opts.rainbowBrackets !== false;
  const semTokens = opts.semanticTokens ?? [];

  // Split punctuation tokens into individual bracket chars when rainbow brackets are enabled,
  // and split tokens at semantic token boundaries when LSP semantic tokens are supplied.
  type StyledSpan = {
    cls: string | null;
    text: string;
    start: number;
    end: number;
  };
  const spans: StyledSpan[] = [];
  const bracketStack: { ch: string; depth: number }[] = [];

  let offset = 0;
  let semIdx = 0;

  for (const tok of baseTokens) {
    const tokStart = offset;
    const tokEnd = offset + tok.text.length;
    offset = tokEnd;

    if (rainbow && tok.kind === "punctuation") {
      for (let k = 0; k < tok.text.length; k++) {
        const ch = tok.text[k];
        const s = tokStart + k;
        if (ch === "(" || ch === "[" || ch === "{") {
          const depth = bracketStack.length % 3;
          bracketStack.push({ ch, depth });
          spans.push({
            cls: `tok-br-${depth}`,
            text: ch,
            start: s,
            end: s + 1,
          });
        } else if (ch === ")" || ch === "]" || ch === "}") {
          const top = bracketStack.at(-1);
          if (top && top.ch === MATCHING_OPEN[ch]) {
            bracketStack.pop();
            spans.push({
              cls: `tok-br-${top.depth}`,
              text: ch,
              start: s,
              end: s + 1,
            });
          } else {
            spans.push({ cls: "tok-br-err", text: ch, start: s, end: s + 1 });
          }
        } else {
          spans.push({
            cls: "tok-punctuation",
            text: ch,
            start: s,
            end: s + 1,
          });
        }
      }
      continue;
    }

    // Apply LSP semantic token override if any overlaps this base token
    if (
      semTokens.length > 0 && tok.kind !== "comment" && tok.kind !== "string"
    ) {
      while (semIdx < semTokens.length && semTokens[semIdx].end <= tokStart) {
        semIdx++;
      }
      if (semIdx < semTokens.length && semTokens[semIdx].start < tokEnd) {
        let cur = tokStart;
        let si = semIdx;
        while (si < semTokens.length && semTokens[si].start < tokEnd) {
          const st = semTokens[si];
          if (st.start > cur) {
            spans.push({
              cls: tok.kind === "plain" ? null : `tok-${tok.kind}`,
              text: tok.text.slice(cur - tokStart, st.start - tokStart),
              start: cur,
              end: st.start,
            });
          }
          const segStart = Math.max(cur, st.start);
          const segEnd = Math.min(tokEnd, st.end);
          if (segEnd > segStart) {
            spans.push({
              cls: st.kind === "plain" ? null : `tok-${st.kind}`,
              text: tok.text.slice(segStart - tokStart, segEnd - tokStart),
              start: segStart,
              end: segEnd,
            });
          }
          cur = segEnd;
          if (st.end <= tokEnd) si++;
          else break;
        }
        if (cur < tokEnd) {
          spans.push({
            cls: tok.kind === "plain" ? null : `tok-${tok.kind}`,
            text: tok.text.slice(cur - tokStart),
            start: cur,
            end: tokEnd,
          });
        }
        continue;
      }
    }

    spans.push({
      cls: tok.kind === "plain" ? null : `tok-${tok.kind}`,
      text: tok.text,
      start: tokStart,
      end: tokEnd,
    });
  }

  let html = "";
  let mIdx = 0;

  for (const sp of spans) {
    while (mIdx < matches.length && matches[mIdx].end <= sp.start) mIdx++;

    const wrap = (segment: string) =>
      sp.cls
        ? `<span class="${sp.cls}">${escapeHtml(segment)}</span>`
        : escapeHtml(segment);

    if (mIdx >= matches.length || matches[mIdx].start >= sp.end) {
      html += wrap(sp.text);
      continue;
    }

    let cursor = sp.start;
    let k = mIdx;
    while (k < matches.length && matches[k].start < sp.end) {
      const m = matches[k];
      if (m.start > cursor) {
        html += wrap(sp.text.slice(cursor - sp.start, m.start - sp.start));
      }
      const s = Math.max(cursor, m.start);
      const e = Math.min(sp.end, m.end);
      if (e > s) {
        const cls = k === activeMatch
          ? "editor-find-mark is-active"
          : "editor-find-mark";
        html += `<mark class="${cls}">${
          wrap(sp.text.slice(s - sp.start, e - sp.start))
        }</mark>`;
      }
      cursor = e;
      if (m.end <= sp.end) k++;
      else break;
    }
    if (cursor < sp.end) {
      html += wrap(sp.text.slice(cursor - sp.start));
    }
  }

  return source.endsWith("\n") ? `${html} ` : html;
}
