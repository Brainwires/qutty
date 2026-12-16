/**
 * Post-Turn Verification Gates for Qutty's Coding tiles:
 * - Parses `.qutty.json` `verify` definitions or auto-detects project verification gates
 *   from `deno.json`, `package.json`, `Cargo.toml`, and `pyproject.toml`.
 * - Formats failing gate outputs into a concise, bounded feedback prompt to send
 *   directly back to the active Coding agent.
 *
 * Client-safe and pure.
 *
 * @module
 */

export interface VerifyGateSpec {
  id: string;
  label: string;
  program: string;
  args: string[];
  source: "qutty.json" | "deno" | "node" | "rust" | "python";
  enabledByDefault: boolean;
}

export interface VerifyGateResult {
  id: string;
  label: string;
  ok: boolean;
  code: number;
  durationMs: number;
  output: string;
  ranAt: number;
}

export interface ProjectManifestInputs {
  quttyJson?: string;
  denoJson?: string;
  packageJson?: string;
  hasCargoToml?: boolean;
  hasPyproject?: boolean;
}

function parseJsonLoose(
  raw: string | undefined,
): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function splitCommandLine(
  cmd: string,
): { program: string; args: string[] } | null {
  const tokens: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  if (tokens.length === 0) return null;
  return { program: tokens[0], args: tokens.slice(1) };
}

/**
 * Derive ordered verification gates from project manifests.
 * Explicit `.qutty.json` `verify` entries take precedence when present.
 */
export function detectVerifyGates(
  manifests: ProjectManifestInputs,
): VerifyGateSpec[] {
  const gates: VerifyGateSpec[] = [];

  const qutty = parseJsonLoose(manifests.quttyJson);
  if (qutty && Array.isArray(qutty.verify)) {
    let idx = 0;
    for (const entry of qutty.verify) {
      if (typeof entry === "string") {
        const parsed = splitCommandLine(entry);
        if (!parsed) continue;
        gates.push({
          id: `custom-${idx++}`,
          label: entry.slice(0, 48),
          program: parsed.program,
          args: parsed.args,
          source: "qutty.json",
          enabledByDefault: true,
        });
      } else if (entry && typeof entry === "object") {
        const e = entry as Record<string, unknown>;
        const rawCmd = typeof e.command === "string" ? e.command.trim() : "";
        if (!rawCmd) continue;
        const explicitArgs = Array.isArray(e.args)
          ? e.args.filter((a): a is string => typeof a === "string")
          : undefined;
        const parsed = explicitArgs
          ? { program: rawCmd, args: explicitArgs }
          : splitCommandLine(rawCmd);
        if (!parsed) continue;
        const label = typeof e.name === "string" && e.name.trim()
          ? e.name.trim().slice(0, 48)
          : `${parsed.program} ${parsed.args.join(" ")}`.trim().slice(0, 48);
        gates.push({
          id: `custom-${idx++}`,
          label,
          program: parsed.program,
          args: parsed.args,
          source: "qutty.json",
          enabledByDefault: e.enabled !== false,
        });
      }
    }
    if (gates.length > 0) return gates;
  }

  const deno = parseJsonLoose(manifests.denoJson);
  if (deno) {
    const tasks = deno.tasks && typeof deno.tasks === "object"
      ? deno.tasks as Record<string, unknown>
      : {};
    gates.push({
      id: "deno-fmt",
      label: "Format check",
      program: "deno",
      args: ["fmt", "--check"],
      source: "deno",
      enabledByDefault: true,
    });
    gates.push({
      id: "deno-lint",
      label: "Lint",
      program: "deno",
      args: ["lint"],
      source: "deno",
      enabledByDefault: true,
    });
    if (typeof tasks.check === "string") {
      gates.push({
        id: "deno-check",
        label: "Typecheck",
        program: "deno",
        args: ["task", "check"],
        source: "deno",
        enabledByDefault: true,
      });
    }
    if (typeof tasks.test === "string") {
      gates.push({
        id: "deno-test",
        label: "Tests",
        program: "deno",
        args: ["task", "test"],
        source: "deno",
        enabledByDefault: false,
      });
    }
    return gates;
  }

  const pkg = parseJsonLoose(manifests.packageJson);
  if (pkg) {
    const scripts = pkg.scripts && typeof pkg.scripts === "object"
      ? pkg.scripts as Record<string, unknown>
      : {};
    for (
      const [script, label, def] of [
        ["lint", "Lint", true],
        ["typecheck", "Typecheck", true],
        ["check", "Check", true],
        ["test", "Tests", false],
      ] as const
    ) {
      if (typeof scripts[script] === "string") {
        gates.push({
          id: `npm-${script}`,
          label,
          program: "npm",
          args: ["run", script],
          source: "node",
          enabledByDefault: def,
        });
      }
    }
    if (gates.length > 0) return gates;
  }

  if (manifests.hasCargoToml) {
    gates.push(
      {
        id: "cargo-check",
        label: "cargo check",
        program: "cargo",
        args: ["check"],
        source: "rust",
        enabledByDefault: true,
      },
      {
        id: "cargo-test",
        label: "cargo test",
        program: "cargo",
        args: ["test"],
        source: "rust",
        enabledByDefault: false,
      },
    );
    return gates;
  }

  if (manifests.hasPyproject) {
    gates.push(
      {
        id: "ruff-check",
        label: "ruff check",
        program: "ruff",
        args: ["check", "."],
        source: "python",
        enabledByDefault: true,
      },
      {
        id: "pytest",
        label: "pytest",
        program: "pytest",
        args: [],
        source: "python",
        enabledByDefault: false,
      },
    );
  }

  return gates;
}

/**
 * Format failing verification gate results into a concise prompt that can be sent
 * straight back to the Coding agent to fix the failures.
 */
export function formatVerifyFailurePrompt(
  results: readonly VerifyGateResult[],
  maxCharsPerGate = 1600,
): string {
  const failed = results.filter((r) => !r.ok);
  if (failed.length === 0) return "";
  const sections = failed.map((r) => {
    const trimmed = r.output.trim();
    const snippet = trimmed.length > maxCharsPerGate
      ? `…${trimmed.slice(-maxCharsPerGate)}`
      : trimmed || `(exit code ${r.code}, no output)`;
    return `### ${r.label} (exit ${r.code})\n\`\`\`\n${snippet}\n\`\`\``;
  });
  return [
    "Post-turn verification failed. Please fix these issues and re-check:",
    "",
    ...sections,
  ].join("\n");
}
