/**
 * Multi-Forge PR & Issue Tracker launcher (GitHub, GitLab, Bitbucket, Forgejo/Gitea,
 * Linear, Jira), 1-Click Harness Updater plans (ZERO X/Grok!), and 1Password `op://`
 * secret reference extraction/validation.
 *
 * Pure and client-safe.
 *
 * @module
 */

export type ForgeKind =
  | "github"
  | "gitlab"
  | "bitbucket"
  | "forgejo"
  | "linear"
  | "jira";

export interface ForgeReference {
  forge: ForgeKind;
  kind: "pr" | "issue";
  id: string;
  repo?: string;
  url?: string;
  suggestedBranch: string;
}

/** Parse a pasted PR/MR/Issue URL or ticket ID (GitHub, GitLab, Bitbucket, Forgejo, Linear, Jira). */
export function parseForgeReference(input: string): ForgeReference | null {
  const s = input.trim();
  if (!s) return null;

  // GitHub PR or Issue URL
  const gh =
    /^https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/(pull|issues)\/(\d+)/i.exec(
      s,
    );
  if (gh) {
    const kind = gh[2].toLowerCase() === "pull" ? "pr" : "issue";
    return {
      forge: "github",
      kind,
      id: `#${gh[3]}`,
      repo: gh[1],
      url: s,
      suggestedBranch: `qutty/gh-${kind}-${gh[3]}`,
    };
  }

  // GitLab MR or Issue URL
  const gl =
    /^https?:\/\/[^/\s]*gitlab[^/\s]*\/(.+?)\/-\/(merge_requests|issues)\/(\d+)/i
      .exec(s);
  if (gl) {
    const kind = gl[2].toLowerCase() === "merge_requests" ? "pr" : "issue";
    return {
      forge: "gitlab",
      kind,
      id: kind === "pr" ? `!${gl[3]}` : `#${gl[3]}`,
      repo: gl[1],
      url: s,
      suggestedBranch: `qutty/gl-${kind}-${gl[3]}`,
    };
  }

  // Bitbucket PR or Issue URL
  const bb =
    /^https?:\/\/bitbucket\.org\/([^/\s]+\/[^/\s]+)\/(pull-requests|issues)\/(\d+)/i
      .exec(s);
  if (bb) {
    const kind = bb[2].toLowerCase() === "pull-requests" ? "pr" : "issue";
    return {
      forge: "bitbucket",
      kind,
      id: `#${bb[3]}`,
      repo: bb[1],
      url: s,
      suggestedBranch: `qutty/bb-${kind}-${bb[3]}`,
    };
  }

  // Forgejo / Codeberg / Gitea PR or Issue URL
  const fj = /^https?:\/\/([^/\s]+)\/([^/\s]+\/[^/\s]+)\/(pulls|issues)\/(\d+)/i
    .exec(s);
  if (fj) {
    const kind = fj[3].toLowerCase() === "pulls" ? "pr" : "issue";
    return {
      forge: "forgejo",
      kind,
      id: `#${fj[4]}`,
      repo: fj[2],
      url: s,
      suggestedBranch: `qutty/forge-${kind}-${fj[4]}`,
    };
  }

  // Linear URL or shorthand (e.g. ENG-142)
  const linUrl =
    /^https?:\/\/linear\.app\/[^/\s]+\/issue\/([A-Z][A-Z0-9]+-\d+)/i.exec(s);
  if (linUrl) {
    const key = linUrl[1].toUpperCase();
    return {
      forge: "linear",
      kind: "issue",
      id: key,
      url: s,
      suggestedBranch: `qutty/${key.toLowerCase()}`,
    };
  }

  // Jira URL
  const jiraUrl =
    /^https?:\/\/[^/\s]*atlassian\.net\/browse\/([A-Z][A-Z0-9]+-\d+)/i.exec(s);
  if (jiraUrl) {
    const key = jiraUrl[1].toUpperCase();
    return {
      forge: "jira",
      kind: "issue",
      id: key,
      url: s,
      suggestedBranch: `qutty/${key.toLowerCase()}`,
    };
  }

  // Shorthand ticket key (e.g. PROJ-42 -> Linear/Jira)
  const keyMatch = /^([A-Z][A-Z0-9]{1,12}-\d{1,6})$/.exec(s);
  if (keyMatch) {
    const key = keyMatch[1];
    return {
      forge: "linear",
      kind: "issue",
      id: key,
      suggestedBranch: `qutty/${key.toLowerCase()}`,
    };
  }

  return null;
}

/** Build a crisp Coding tile starter prompt for a parsed Forge PR or Issue reference. */
export function buildForgeTaskPrompt(
  ref: ForgeReference,
  ghAccount?: string,
): string {
  const acctNote = ghAccount?.trim()
    ? `\nNote: Use GitHub account \`${ghAccount.trim()}\` (\`gh auth switch -u ${ghAccount.trim()}\` if needed).`
    : "";
  if (ref.kind === "pr") {
    return `Review and work on ${ref.forge.toUpperCase()} ${ref.id}${
      ref.repo ? ` in ${ref.repo}` : ""
    }${
      ref.url ? ` (${ref.url})` : ""
    }.\nInspect the diff, summarize any bugs, regressions, or missing tests, and prepare fixes.${acctNote}`;
  }
  return `Implement ${ref.forge.toUpperCase()} issue ${ref.id}${
    ref.repo ? ` in ${ref.repo}` : ""
  }${
    ref.url ? ` (${ref.url})` : ""
  }.\nInspect the codebase, design a minimal clean fix with unit tests, and verify everything passes.${acctNote}`;
}

export interface HarnessUpdateSpec {
  id: string;
  label: string;
  binary: string;
  program: string;
  args: string[];
  note: string;
}

/** Supported coding harness CLIs for 1-click updates (strictly excludes X / Grok). */
export const HARNESS_UPDATE_SPECS: readonly HarnessUpdateSpec[] = [
  {
    id: "claude",
    label: "Claude Code",
    binary: "claude",
    program: "claude",
    args: ["update"],
    note: "Runs `claude update` via official CLI",
  },
  {
    id: "codex",
    label: "OpenAI Codex CLI",
    binary: "codex",
    program: "npm",
    args: ["install", "-g", "@openai/codex@latest"],
    note: "Updates @openai/codex globally via npm",
  },
  {
    id: "agy",
    label: "Google Antigravity (agy)",
    binary: "agy",
    program: "agy",
    args: ["update"],
    note: "Runs `agy update` via official CLI",
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    binary: "gemini",
    program: "npm",
    args: ["install", "-g", "@google/gemini-cli@latest"],
    note: "Updates @google/gemini-cli globally via npm",
  },
  {
    id: "opencode",
    label: "OpenCode",
    binary: "opencode",
    program: "opencode",
    args: ["upgrade"],
    note: "Runs `opencode upgrade` via official CLI",
  },
  {
    id: "aider",
    label: "Aider",
    binary: "aider",
    program: "pip",
    args: ["install", "--upgrade", "aider-chat"],
    note: "Upgrades aider-chat via pip",
  },
];

export function harnessUpdateSpec(id: string): HarnessUpdateSpec | undefined {
  return HARNESS_UPDATE_SPECS.find((s) => s.id === id);
}

const OP_REF_RE =
  /\bop:\/\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+\b/g;

/** Validate a single 1Password `op://vault/item/field` reference (no shell metacharacters). */
export function isValidOpReference(ref: string): boolean {
  const s = ref.trim();
  if (!s.startsWith("op://") || s.length > 256) return false;
  if (/[;&|`$<>()\r\n]/.test(s)) return false;
  const parts = s.slice(5).split("/");
  return parts.length >= 3 && parts.every((p) => p.trim().length > 0);
}

/** Extract all unique valid 1Password `op://...` references from a text/env block. */
export function extractOpReferences(text: string): string[] {
  const found = new Set<string>();
  OP_REF_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = OP_REF_RE.exec(text)) !== null) {
    if (isValidOpReference(m[0])) found.add(m[0]);
  }
  return [...found];
}
