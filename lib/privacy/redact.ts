/**
 * Pure secret / API-key detection, redaction, and code-quote formatting for
 * Coding tile composer safety and Broadcast/Privacy mode.
 *
 * Client-safe and zero dependencies.
 *
 * @module
 */

export type SecretKind =
  | "anthropic"
  | "openai"
  | "github"
  | "aws"
  | "stripe"
  | "slack"
  | "google"
  | "pem"
  | "jwt"
  | "env";

export interface SecretMatch {
  id: string;
  kind: SecretKind;
  label: string;
  envHint: string;
  start: number;
  end: number;
  raw: string;
  preview: string;
}

interface SecretPattern {
  kind: SecretKind;
  label: string;
  envHint: string;
  regex: RegExp;
  group?: number;
}

const PATTERNS: readonly SecretPattern[] = [
  {
    kind: "pem",
    label: "Private Key (PEM)",
    envHint: "$PRIVATE_KEY",
    regex:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{16,4096}?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  {
    kind: "anthropic",
    label: "Anthropic API Key",
    envHint: "$ANTHROPIC_API_KEY",
    regex: /\bsk-ant-[A-Za-z0-9_-]{18,}\b/g,
  },
  {
    kind: "openai",
    label: "OpenAI API Key",
    envHint: "$OPENAI_API_KEY",
    regex: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{24,}\b/g,
  },
  {
    kind: "github",
    label: "GitHub Token",
    envHint: "$GITHUB_TOKEN",
    regex:
      /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{24,}\b|\bgithub_pat_[A-Za-z0-9_]{24,}\b/g,
  },
  {
    kind: "aws",
    label: "AWS Access Key",
    envHint: "$AWS_ACCESS_KEY_ID",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    kind: "stripe",
    label: "Stripe Secret Key",
    envHint: "$STRIPE_SECRET_KEY",
    regex: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{18,}\b/g,
  },
  {
    kind: "slack",
    label: "Slack Token",
    envHint: "$SLACK_TOKEN",
    regex: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g,
  },
  {
    kind: "google",
    label: "Google API Key",
    envHint: "$GOOGLE_API_KEY",
    regex: /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  },
  {
    kind: "jwt",
    label: "Bearer / JWT Token",
    envHint: "$AUTH_TOKEN",
    regex:
      /\beyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/g,
  },
  {
    kind: "env",
    label: "Secret Assignment",
    envHint: "$SECRET",
    regex:
      /\b([A-Z][A-Z0-9_]{2,}(?:API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY))\s*=\s*["']?([^\s"'`]{12,})["']?/g,
    group: 2,
  },
];

function maskPreview(raw: string): string {
  if (raw.startsWith("-----BEGIN")) return "-----BEGIN PRIVATE KEY-----…";
  if (raw.length <= 12) return `${raw.slice(0, 3)}••••`;
  return `${raw.slice(0, 6)}…${raw.slice(-4)}`;
}

/** Detect likely API keys, tokens, and private keys in prompt text without overlaps. */
export function detectSecrets(text: string): SecretMatch[] {
  if (!text || text.length < 12) return [];
  const rawMatches: SecretMatch[] = [];

  for (const pat of PATTERNS) {
    pat.regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pat.regex.exec(text)) !== null) {
      let value = m[0];
      let start = m.index;
      let envHint = pat.envHint;
      if (pat.group !== undefined && m[pat.group]) {
        value = m[pat.group];
        start = m.index + m[0].indexOf(value);
        if (m[1]) envHint = `$${m[1]}`;
      }
      const end = start + value.length;
      // Ignore obvious placeholders like $ENV_VAR or YOUR_API_KEY_HERE.
      if (
        value.startsWith("$") ||
        /^<[^>]+>$/.test(value) ||
        /^(?:YOUR|EXAMPLE|DUMMY|FAKE|REPLACE|PLACEHOLDER)/i.test(value)
      ) {
        continue;
      }
      rawMatches.push({
        id: `${pat.kind}:${start}:${end}`,
        kind: pat.kind,
        label: pat.label,
        envHint,
        start,
        end,
        raw: value,
        preview: maskPreview(value),
      });
      if (rawMatches.length >= 24) break;
    }
  }

  rawMatches.sort((a, b) =>
    a.start - b.start || (b.end - b.start) - (a.end - a.start)
  );
  const merged: SecretMatch[] = [];
  for (const item of rawMatches) {
    const prev = merged.at(-1);
    if (prev && item.start < prev.end) continue;
    merged.push(item);
  }
  return merged;
}

/** Replace detected secrets in `text` with env-var placeholders (e.g. `$ANTHROPIC_API_KEY`). */
export function redactSecretMatches(
  text: string,
  matches: readonly SecretMatch[] = detectSecrets(text),
  replacement: (m: SecretMatch) => string = (m) => m.envHint,
): string {
  if (matches.length === 0) return text;
  const sorted = [...matches].sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const m of sorted) {
    if (m.start < cursor) continue;
    out += text.slice(cursor, m.start);
    out += replacement(m);
    cursor = m.end;
  }
  out += text.slice(cursor);
  return out;
}

/** Format a quoted code selection from Editor or SCM Diff into a clean composer block. */
export function formatQuotedSelection(opts: {
  path: string;
  startLine?: number;
  endLine?: number;
  code: string;
  language?: string;
}): string {
  const cleanPath = opts.path.trim();
  const range = opts.startLine !== undefined
    ? opts.endLine !== undefined && opts.endLine > opts.startLine
      ? `:${opts.startLine}-${opts.endLine}`
      : `:${opts.startLine}`
    : "";
  const lang = opts.language?.trim() ?? "";
  const body = opts.code.replace(/\r\n/g, "\n").trimEnd();
  return `@${cleanPath}${range}\n\`\`\`${lang}\n${body}\n\`\`\`\n`;
}
