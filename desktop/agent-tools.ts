// Desktop extension (`agentTools`) for Coding Tiles:
// - Discovers project verification gates (.qutty.json, deno.json, package.json, Cargo.toml,
//   pyproject.toml) and custom slash commands / skills / rules (.claude/commands, .qutty/commands,
//   skills/*/SKILL.md, CLAUDE.md, AGENTS.md, GEMINI.md, .cursorrules, .qutty/rules/*.md).
// - Runs a single verification gate command with bounded output and a 60s timeout.

import { defineDesktopExtension } from "denext/desktop";
import { objectSchema, str } from "./schema.ts";
import { resolveProgram } from "./pty.ts";
import { isAbsolutePath, joinLike } from "../lib/os-path.ts";
import {
  detectVerifyGates,
  type VerifyGateResult,
} from "../lib/agent/verify-gates.ts";
import {
  buildCatalogItem,
  type ProjectCatalogItem,
  type ProjectSkillsCatalog,
} from "../lib/agent/skills-catalog.ts";
import type { AgentProjectTools } from "../lib/agent/tools-client.ts";

const MAX_READ_BYTES = 128 * 1024;
const MAX_OUTPUT_CHARS = 12_000;
const GATE_TIMEOUT_MS = 60_000;
const dec = new TextDecoder();

async function readTextIfSmall(path: string): Promise<string | undefined> {
  try {
    const st = await Deno.stat(path);
    if (!st.isFile || st.size > MAX_READ_BYTES) return undefined;
    return await Deno.readTextFile(path);
  } catch {
    return undefined;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    const st = await Deno.stat(path);
    return st.isFile;
  } catch {
    return false;
  }
}

async function scanMarkdownDir(
  root: string,
  relDir: string,
  kind: ProjectCatalogItem["kind"],
  out: ProjectCatalogItem[],
  limit = 60,
): Promise<void> {
  const fullDir = joinLike(root, relDir);
  try {
    for await (const entry of Deno.readDir(fullDir)) {
      if (out.length >= limit) break;
      if (!entry.isFile || !entry.name.toLowerCase().endsWith(".md")) continue;
      const relPath = `${relDir}/${entry.name}`;
      const fullPath = joinLike(root, relPath);
      const content = await readTextIfSmall(fullPath);
      if (content === undefined) continue;
      out.push(buildCatalogItem({
        kind,
        path: fullPath,
        relPath,
        fallbackName: entry.name.replace(/\.md$/i, ""),
        content,
      }));
    }
  } catch { /* directory absent */ }
}

async function scanSkillDirs(
  root: string,
  relDir: string,
  out: ProjectCatalogItem[],
  seen: Set<string>,
  limit = 60,
): Promise<void> {
  const fullDir = joinLike(root, relDir);
  try {
    for await (const entry of Deno.readDir(fullDir)) {
      if (out.length >= limit) break;
      if (!entry.isDirectory) continue;
      const relPath = `${relDir}/${entry.name}/SKILL.md`;
      const fullPath = joinLike(root, relPath);
      const content = await readTextIfSmall(fullPath);
      if (content === undefined) continue;
      const item = buildCatalogItem({
        kind: "skill",
        path: fullPath,
        relPath,
        fallbackName: entry.name,
        content,
      });
      if (seen.has(item.name)) continue;
      seen.add(item.name);
      out.push(item);
    }
  } catch { /* directory absent */ }
}

export class AgentToolsService {
  async discover(cwd: string): Promise<AgentProjectTools> {
    if (!isAbsolutePath(cwd)) throw new Error("cwd must be absolute");

    const [quttyJson, denoJson, denoJsonc, packageJson, hasCargo, hasPy] =
      await Promise.all([
        readTextIfSmall(joinLike(cwd, ".qutty.json")),
        readTextIfSmall(joinLike(cwd, "deno.json")),
        readTextIfSmall(joinLike(cwd, "deno.jsonc")),
        readTextIfSmall(joinLike(cwd, "package.json")),
        fileExists(joinLike(cwd, "Cargo.toml")),
        fileExists(joinLike(cwd, "pyproject.toml")),
      ]);

    const gates = detectVerifyGates({
      quttyJson,
      denoJson: denoJson ?? denoJsonc,
      packageJson,
      hasCargoToml: hasCargo,
      hasPyproject: hasPy,
    });

    const commands: ProjectCatalogItem[] = [];
    const skills: ProjectCatalogItem[] = [];
    const rules: ProjectCatalogItem[] = [];
    const seenSkills = new Set<string>();

    await Promise.all([
      scanMarkdownDir(cwd, ".claude/commands", "command", commands),
      scanMarkdownDir(cwd, ".qutty/commands", "command", commands),
      scanSkillDirs(cwd, ".claude/skills", skills, seenSkills),
      scanSkillDirs(cwd, ".gemini/skills", skills, seenSkills),
      scanSkillDirs(cwd, ".codex/skills", skills, seenSkills),
      scanSkillDirs(cwd, "skills", skills, seenSkills),
      scanMarkdownDir(cwd, ".qutty/rules", "rule", rules),
    ]);

    for (
      const ruleFile of [
        "CLAUDE.md",
        "AGENTS.md",
        "GEMINI.md",
        ".cursorrules",
        ".github/copilot-instructions.md",
      ]
    ) {
      const fullPath = joinLike(cwd, ruleFile);
      const content = await readTextIfSmall(fullPath);
      if (content !== undefined) {
        rules.push(buildCatalogItem({
          kind: "rule",
          path: fullPath,
          relPath: ruleFile,
          fallbackName: ruleFile,
          content,
        }));
      }
    }

    commands.sort((a, b) => a.name.localeCompare(b.name));
    skills.sort((a, b) => a.name.localeCompare(b.name));
    rules.sort((a, b) => a.relPath.localeCompare(b.relPath));

    const catalog: ProjectSkillsCatalog = { commands, skills, rules };
    return { cwd, gates, catalog };
  }

  async runGate(req: {
    cwd: string;
    id: string;
    label: string;
    program: string;
    args: string[];
  }): Promise<VerifyGateResult> {
    if (!isAbsolutePath(req.cwd)) throw new Error("cwd must be absolute");
    const started = Date.now();
    const bin = await resolveProgram(req.program);
    if (!bin) {
      return {
        id: req.id,
        label: req.label,
        ok: false,
        code: 127,
        durationMs: Date.now() - started,
        output: `Program not found on PATH: ${req.program}`,
        ranAt: Date.now(),
      };
    }

    try {
      const out = await new Deno.Command(bin, {
        args: req.args,
        cwd: req.cwd,
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
        signal: AbortSignal.timeout(GATE_TIMEOUT_MS),
      }).output();
      const combined = [dec.decode(out.stdout), dec.decode(out.stderr)]
        .filter((s) => s.trim().length > 0)
        .join("\n");
      const bounded = combined.length > MAX_OUTPUT_CHARS
        ? `…(truncated)\n${combined.slice(-MAX_OUTPUT_CHARS)}`
        : combined;
      return {
        id: req.id,
        label: req.label,
        ok: out.success,
        code: out.code,
        durationMs: Date.now() - started,
        output: bounded,
        ranAt: Date.now(),
      };
    } catch (e) {
      return {
        id: req.id,
        label: req.label,
        ok: false,
        code: -1,
        durationMs: Date.now() - started,
        output: e instanceof Error ? e.message : String(e),
        ranAt: Date.now(),
      };
    }
  }
}

const service = new AgentToolsService();

const discoverInput = objectSchema<{ cwd: string }>((v, issues) => ({
  cwd: str(v, "cwd", issues, 4096),
}));

const runGateInput = objectSchema<{
  cwd: string;
  id: string;
  label: string;
  program: string;
  args: string[];
}>((v, issues) => {
  const rawArgs = Array.isArray(v.args) ? v.args : [];
  const args: string[] = [];
  for (const a of rawArgs.slice(0, 64)) {
    if (typeof a === "string" && a.length <= 1024) args.push(a);
  }
  return {
    cwd: str(v, "cwd", issues, 4096),
    id: str(v, "id", issues, 128),
    label: str(v, "label", issues, 128),
    program: str(v, "program", issues, 256),
    args,
  };
});

export default defineDesktopExtension({
  name: "agentTools",
  methods: {
    agentToolsDiscover: {
      input: discoverInput,
      handler: (args: unknown): Promise<AgentProjectTools> =>
        service.discover((args as { cwd: string }).cwd),
    },
    agentToolsRunGate: {
      input: runGateInput,
      handler: (args: unknown): Promise<VerifyGateResult> =>
        service.runGate(
          args as {
            cwd: string;
            id: string;
            label: string;
            program: string;
            args: string[];
          },
        ),
    },
  },
});
